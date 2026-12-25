"""Xiaoyuzhou popularity via the public xyzrank ranking (ADR 0002)."""

from datetime import UTC, datetime, timedelta

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.refresh_store import DiscoveryRefreshStore
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.discovery.xyzrank import parse_episodes, parse_podcasts, sync_xyzrank
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord

PID_A, PID_B, PID_BROKEN = "a" * 24, "b" * 24, "c" * 24
EP_HOT, EP_OTHER = "1" * 24, "2" * 24


def _podcast_item(rank, pid, name, genre):
    links = f"[{{'name': 'xyz', 'url': 'https://www.xiaoyuzhoufm.com/podcast/{pid}'}}]"
    return {"rank": rank, "name": name, "primaryGenreName": genre, "links": links,
            "avgPlayCount": 1000 * (10 - rank)}  # fmt: skip


def _feed(pid, episode_ids):
    now = datetime.now(UTC)
    return FeedResult(
        podcast=PodcastRecord(
            title=f"Show {pid[:2]}",
            feed_url=f"https://www.xiaoyuzhoufm.com/podcast/{pid}",
            resolved_at=now,
        ),
        episodes=[
            EpisodeRecord(
                guid=f"xiaoyuzhou:{eid}",
                episode_key=f"xiaoyuzhou:{eid}",
                title=f"Episode {eid[:2]}",
                published_at=now - timedelta(days=1),
                enclosure_url=f"https://media.example/{eid}.m4a",
                episode_url=f"https://www.xiaoyuzhoufm.com/episode/{eid}",
                rss_item_hash=eid,
            )
            for eid in episode_ids
        ],
        requested_count=8,
        available_count=len(episode_ids),
    )


def test_parsers_keep_only_xiaoyuzhou_links():
    podcasts = parse_podcasts(
        [_podcast_item(1, PID_A, "岩中花述", "艺术"), {"rank": 2, "name": "无链接", "links": "[]"}]
    )
    assert [(p.rank, p.genre, p.podcast_url[-24:]) for p in podcasts] == [(1, "艺术", PID_A)]
    episodes = parse_episodes(
        [{"rank": 3, "title": "x", "link": f"https://www.xiaoyuzhoufm.com/episode/{EP_HOT}",
          "playCount": 362106}, {"rank": 4, "link": "https://evil.example/episode/1"}]
    )  # fmt: skip
    assert [(e.rank, e.episode_key, e.play_count) for e in episodes] == [
        (3, f"xiaoyuzhou:{EP_HOT}", 362106.0)
    ]


def test_sync_records_both_charts_isolates_failures_and_stays_metadata_only(tmp_path):
    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    items = {
        "podcasts": [
            _podcast_item(1, PID_A, "节目 A", "商业"),
            _podcast_item(2, PID_BROKEN, "坏节目", "科技"),
        ],
        "episodes": [
            {"rank": 1, "title": "热门", "link": f"https://www.xiaoyuzhoufm.com/episode/{EP_HOT}",
             "playCount": 500000},
            {"rank": 2, "title": "别处", "link": f"https://www.xiaoyuzhoufm.com/episode/{EP_OTHER}",
             "playCount": 200000},
        ],
    }  # fmt: skip
    pages = []

    def fetch_page(url, limit):
        pages.append(url)
        if PID_BROKEN in url:
            raise RuntimeError("page unavailable")
        if EP_OTHER in url:
            return _feed(PID_B, [EP_OTHER])
        return _feed(PID_A, [EP_HOT])

    pauses = []
    outcome = sync_xyzrank(
        database,
        fetch_items=lambda kind, limit: items[kind],
        fetch_page=fetch_page,
        pause=pauses.append,
        shownotes_budget=0,  # ranking-phase fetches only; Shownotes have their own test
    )
    assert outcome == {
        "podcasts": 1, "podcast_failures": 1, "episodes": 2, "episode_failures": 0,
        "shownotes": {"checked": 0, "stored": 0, "rejected": 0, "failed": 0},
        "metadata_only": True,
    }  # fmt: skip
    # EP_HOT came with its show; only EP_OTHER needed its own page.
    assert sum(EP_OTHER in url for url in pages) == 1 and not any(EP_HOT in url for url in pages)
    assert pauses, "requests are spaced out"
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0
        ranking = connection.execute(
            """SELECT snapshot.storefront, ranking.categories_json FROM discovery_podcast_rankings
               ranking JOIN discovery_snapshots snapshot ON snapshot.id=ranking.snapshot_id"""
        ).fetchone()
    assert tuple(ranking) == ("xyz", '["商业"]')

    home = SQLiteDiscoveryStore(database).home()
    providers = {episode.source_provider for episode in home.popular_episodes}
    assert "xyzrank-xiaoyuzhou" in providers
    assert "youtube-yt-dlp-search" not in providers, "queues stay separated by provider"
    assert [podcast.title for podcast in home.popular_podcasts][:1] == ["Show aa"]

    sources = DiscoveryRefreshStore(database, tmp_path / "data", None).sources()
    assert {"provider": "xyzrank", "scope": "xyz"}.items() <= next(
        source for source in sources if source["provider"] == "xyzrank"
    ).items()


def test_show_charted_by_apple_and_xiaoyuzhou_is_one_podcast_and_episodes_do_not_repeat(tmp_path):
    from podcast_news_lab.discovery.snapshot_store import PodcastRankingEntry
    from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore

    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    now = datetime.now(UTC)
    apple_feed = _feed(PID_A, [EP_HOT]).model_copy(
        update={
            "podcast": PodcastRecord(
                apple_collection_id="1582119137",
                title="Show aa",
                author="GIADA",
                feed_url="https://feed.example/hwen8wf69c6g",
                resolved_at=now,
            ),
            "episodes": [
                EpisodeRecord(
                    guid="rss-guid-1",
                    episode_key="guid:rss-guid-1",
                    title="Episode 11",
                    published_at=now - timedelta(days=1),
                    enclosure_url="https://media.example/rss-1.m4a",
                    rss_item_hash="rss-1",
                )
            ],
        }
    )
    catalog = SQLitePublicCorpusStore(database).sync_catalog(
        apple_feed, discovery_source="apple-top", processing_policy="metadata_only"
    )
    store = SQLiteDiscoveryStore(database)
    store.replace_popular_podcast_snapshot(
        provider="apple-marketing-tools",
        storefront="cn",
        source_url="https://rss.example/cn",
        fetched_at=now.isoformat(),
        expires_at=(now + timedelta(hours=6)).isoformat(),
        entries=(PodcastRankingEntry(1, catalog.podcast_id, "1582119137", ("艺术",)),),
    )
    items = {
        "podcasts": [_podcast_item(1, PID_A, "Show aa", "艺术")],
        "episodes": [
            {"rank": 1, "title": "Episode 11",
             "link": f"https://www.xiaoyuzhoufm.com/episode/{EP_HOT}", "playCount": 500000},
        ],
    }  # fmt: skip
    sync_xyzrank(
        database,
        fetch_items=lambda kind, limit: items[kind],
        fetch_page=lambda url, limit: _feed(PID_A, [EP_HOT]),
        pause=lambda seconds: None,
    )

    home = store.home()
    assert [podcast.id for podcast in home.popular_podcasts] == [catalog.podcast_id]
    titles = [episode.title for episode in home.popular_episodes]
    assert titles.count("Episode 11") == 1, titles
    with database.connect() as connection:
        # Snapshots keep both raw source facts; only ranking merges them.
        rankings = connection.execute("SELECT COUNT(*) FROM discovery_podcast_rankings").fetchone()
    assert rankings[0] == 2


def test_a_show_already_in_the_catalog_is_ranked_on_its_feed_record(tmp_path):
    from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore

    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    now = datetime.now(UTC)
    rss = _feed(PID_A, [EP_HOT]).model_copy(
        update={
            "podcast": PodcastRecord(
                title="Show aa", author="王子Wz", feed_url="https://feed.example/rss",
                resolved_at=now,
            ),
            "episodes": [
                EpisodeRecord(
                    guid="rss-guid", episode_key="guid:rss", title="Episode 11",
                    published_at=now - timedelta(days=1),
                    enclosure_url="https://media.example/rss.m4a", rss_item_hash="rss",
                )
            ],
        }
    )  # fmt: skip
    catalog = SQLitePublicCorpusStore(database).sync_catalog(
        rss, discovery_source="podcast-detail-refresh", processing_policy="metadata_only"
    )
    page = _feed(PID_A, [EP_HOT])
    page = page.model_copy(update={"podcast": page.podcast.model_copy(update={"author": "王子Wz"})})
    items = {
        "podcasts": [_podcast_item(1, PID_A, "Show aa", "新闻")],
        "episodes": [
            {"rank": 1, "title": "Episode 11",
             "link": f"https://www.xiaoyuzhoufm.com/episode/{EP_HOT}", "playCount": 1},
        ],
    }  # fmt: skip

    outcome = sync_xyzrank(
        database,
        fetch_items=lambda kind, limit: items[kind],
        fetch_page=lambda url, limit: page,
        pause=lambda seconds: None,
    )

    assert outcome["podcasts"] == 1 and outcome["episodes"] == 1
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM podcasts").fetchone()[0] == 1
        ranked = connection.execute("SELECT podcast_id FROM discovery_podcast_rankings")
        hot = connection.execute("SELECT episode_id FROM discovery_episode_rankings")
        assert ranked.fetchone()[0] == catalog.podcast_id
        assert hot.fetchone()[0] == catalog.episode_ids[0], "the hot episode is the feed's copy"


def test_page_record_episodes_get_their_full_shownotes_once(tmp_path):
    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    flattened = "第四套人民币100元，仅为历史资料配图："
    rich = (
        "<p>第四套人民币100元，仅为历史资料配图：</p>"
        '<p><img src="https://image.xyzcdn.net/rmb100.jpg"/></p>'
    )

    def page(rich_text: bool):
        feed = _feed(PID_A, [EP_HOT])
        episode = feed.episodes[0].model_copy(
            update={"description": rich if rich_text else flattened}
        )
        return feed.model_copy(update={"episodes": [episode]})

    fetched: list[str] = []

    def fetch_page(url, limit):
        fetched.append(url)
        return page(rich_text="/episode/" in url)

    items = {"podcasts": [_podcast_item(1, PID_A, "节目 A", "商业")], "episodes": []}
    first = sync_xyzrank(
        database,
        fetch_items=lambda kind, limit: items[kind],
        fetch_page=fetch_page,
        pause=lambda seconds: None,
    )
    assert first["shownotes"] == {"checked": 1, "stored": 1, "rejected": 0, "failed": 0}
    with database.connect() as connection:
        stored = connection.execute(
            "SELECT source_url, shownotes_html FROM episode_shownotes_sources"
        ).fetchone()
    assert stored[0] == f"https://www.xiaoyuzhoufm.com/episode/{EP_HOT}"
    assert "<img" in stored[1], "the episode page keeps the picture the show page drops"

    fetched.clear()
    second = sync_xyzrank(
        database,
        fetch_items=lambda kind, limit: items[kind],
        fetch_page=fetch_page,
        pause=lambda seconds: None,
    )
    assert second["shownotes"]["checked"] == 0
    assert not any("/episode/" in url for url in fetched), "an episode page is read only once"
