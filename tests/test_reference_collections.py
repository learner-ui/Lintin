"""Mirroring a captured reference collection list (user request 2026-10-26)."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.collection_store import SQLiteDiscoveryCollectionStore
from podcast_news_lab.discovery.reference_collections import (
    ReferenceCollectionImporter,
    load_reference_collections,
)
from podcast_news_lab.discovery.refresh_worker import select_sources
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore


def _feed(title, feed_url, episodes):
    when = datetime(2026, 10, 20, tzinfo=UTC)
    return FeedResult(
        podcast=PodcastRecord(title=title, author="作者", feed_url=feed_url, resolved_at=when),
        episodes=[
            EpisodeRecord(guid=key, episode_key=key, title=name, published_at=when,
                          enclosure_url=f"https://media.example/{key}.mp3", rss_item_hash=key)
            for key, name in episodes
        ],
        requested_count=len(episodes),
        available_count=len(episodes),
    )  # fmt: skip


def test_collections_are_mirrored_with_our_name_and_replace_the_others(tmp_path):
    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    public = SQLitePublicCorpusStore(database)
    known = public.sync_catalog(
        _feed("知行小酒馆", "https://feed.example/zx", [("zx-1", "E255 从大结果到大红果")]),
        discovery_source="apple-top",
        processing_policy="metadata_only",
    )
    store = SQLiteDiscoveryCollectionStore(database)
    store.replace_editorial_collection(
        collection_id="old-topic", name="旧专题", episode_ids=tuple(known.episode_ids),
        selection_basis="metadata_topic_editorial_v3",
    )  # fmt: skip
    source = tmp_path / "captured.json"
    known_episode = {
        "title": "E255 从大结果到大红果",
        "podcast": "知行小酒馆",
        "date": "19 Oct 2026",
    }
    rss_episode = {
        "title": "The Missing Infrastructure for AI Agents",
        "podcast": "The a16z Show",
        "date": "21 Oct 2026",
    }
    video_only = {"title": "Only on video", "podcast": "Video Only Show", "date": "20 Oct 2026"}
    captured = [
        {
            "id": "42",
            "card": ["Podwise Weekly Picks", "Top 10 podcast episodes, Week 43"],
            "episodes": [known_episode, rss_episode, video_only],
        },
        {
            "id": "41",
            "card": ["Podwise 每周精选", "2026 年第 43 周：本周最值得听的 10 期"],
            "episodes": [video_only],
        },
    ]
    source.write_text(json.dumps(captured, ensure_ascii=False), encoding="utf-8")  # fmt: skip
    searches, fetched = [], []

    def search(*, query, country, limit):
        searches.append((query, country))
        if query == "The a16z Show":
            return [SimpleNamespace(title="The a16z Show", feed_url="https://feeds.example/a16z")]
        return []

    def fetch_feed(url, *, requested_count, timeout_seconds):
        fetched.append(url)
        return _feed("The a16z Show", url, [("a16z-1", "The Missing Infrastructure for AI Agents"),
                                             ("a16z-2", "Another episode")])  # fmt: skip

    importer = ReferenceCollectionImporter(
        database, search=search, fetch_feed=fetch_feed, pause=lambda seconds: None
    )
    collections = load_reference_collections(source)

    dry = importer.run(collections, apply=False)
    assert dry["applied"] is False and dry["episodes_resolved"] == 2
    assert [c.name for c in store.editorial_collections(limit=10, episodes_per_collection=4)] == [
        "旧专题"
    ], "a dry run writes nothing"

    report = importer.run(collections, apply=True)
    assert report["published"] == 1 and report["retired"] == 1
    assert report["unresolved_shows"] == [
        {"podcast": "Video Only Show", "error": "no Apple Podcasts listing with a public feed"}
    ]
    shown = store.editorial_collections(limit=10, episodes_per_collection=10)
    assert [(c.id, c.name, c.description) for c in shown] == [
        ("ref-42", "聆听 Weekly Picks", "Top 10 podcast episodes, Week 43")
    ]
    assert [e.title for e in shown[0].episodes] == [
        "E255 从大结果到大红果",
        "The Missing Infrastructure for AI Agents",
    ], "reference order kept; only the wanted feed episode is cataloged"
    assert ("知行小酒馆", "cn") not in searches, "an episode already in the catalog needs no lookup"
    with database.connect() as connection:
        unwanted = connection.execute("SELECT COUNT(*) FROM episodes WHERE episode_key='a16z-2'")
        assert unwanted.fetchone()[0] == 0


def test_a_host_can_switch_off_automatic_topic_curation():
    sources = [{"provider": "apple"}, {"provider": "editorial"}, {"provider": "youtube"}]
    assert select_sources(sources, editorial_only=False, no_youtube=True, no_editorial=True) == [
        {"provider": "apple"}
    ]


def test_feeds_read_on_another_host_are_imported_without_going_online(tmp_path):
    from podcast_news_lab.discovery.reference_collections import (
        load_prefetched_feeds,
        prefetch_reference_feeds,
    )

    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    wanted = {"title": "Wanted episode", "podcast": "All-In Podcast", "date": "22 Oct 2026"}
    source = tmp_path / "captured.json"
    source.write_text(
        json.dumps([{"id": "43", "card": ["AI Cyber Defense", "Agents vs defenders"],
                     "episodes": [wanted]}]),
        encoding="utf-8",
    )  # fmt: skip
    collections = load_reference_collections(source)

    # The Mac can reach the feed; it keeps only the episode the collection needs.
    prefetched = prefetch_reference_feeds(
        collections,
        search=lambda **_: [SimpleNamespace(title="All-In Podcast", feed_url="https://f/allin")],
        fetch_feed=lambda url, **_: _feed(
            "All-In Podcast", url, [("allin-1", "Wanted episode"), ("allin-2", "Other")]
        ),
        pause=lambda seconds: None,
    )
    assert prefetched["errors"] == {}
    assert [e["title"] for e in prefetched["feeds"]["All-In Podcast"][0]["episodes"]] == [
        "Wanted episode"
    ]
    feeds_file = tmp_path / "feeds.json"
    feeds_file.write_text(json.dumps(prefetched), encoding="utf-8")

    def offline(**_):
        raise AssertionError("the server must not search when feeds were prefetched")

    report = ReferenceCollectionImporter(
        database, search=offline, prefetched=load_prefetched_feeds(feeds_file)
    ).run(collections, apply=True)
    assert report["published"] == 1 and report["episodes_resolved"] == 1


def test_missing_shows_fall_back_to_episode_title_search_and_then_youtube(tmp_path):
    from podcast_news_lab.discovery.reference_collections import prefetch_reference_feeds

    source = tmp_path / "captured.json"
    source.write_text(
        json.dumps([{"id": "36", "card": ["AI Capital", "Debt and IPOs"], "episodes": [
            {"title": "How AI gets financed", "podcast": "20VC with Harry Stebbings",
             "date": "20 Oct 2026"},
            {"title": "Markets wrap on video", "podcast": "Bloomberg Television",
             "date": "21 Oct 2026"},
        ]}]),
        encoding="utf-8",
    )  # fmt: skip
    searched, videos = [], []

    def episode_search(*, query, country, limit):
        searched.append((query, country))
        if query == "How AI gets financed":
            return [("How AI gets financed", "https://feeds.example/twenty-minute-vc")]
        return []

    def youtube(title):
        videos.append(title)
        if title == "Markets wrap on video":
            return _feed("Bloomberg Television", "https://www.youtube.com/@business",
                         [("yt:abc", "Markets wrap on video")])  # fmt: skip
        return None

    result = prefetch_reference_feeds(
        load_reference_collections(source),
        search=lambda **_: [],  # neither show is listed under this name
        episode_search=episode_search,
        fetch_feed=lambda url, **_: _feed(
            "The Twenty Minute VC", url, [("vc-1", "How AI gets financed"), ("vc-2", "Other")]
        ),
        youtube=youtube,
        pause=lambda seconds: None,
    )

    assert result["errors"] == {}
    vc = result["feeds"]["20VC with Harry Stebbings"][0]
    assert vc["podcast"]["title"] == "The Twenty Minute VC"
    assert [e["title"] for e in vc["episodes"]] == ["How AI gets financed"]
    assert result["feeds"]["Bloomberg Television"][0]["episodes"][0]["title"] == (
        "Markets wrap on video"
    )
    assert videos == ["Markets wrap on video"], "YouTube is only tried when Apple has nothing"


def test_an_item_renamed_since_capture_is_matched_only_through_its_pin(tmp_path):
    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    source = tmp_path / "captured.json"
    source.write_text(
        json.dumps([{"id": "42", "card": ["Podwise Weekly Picks", "Week 43"], "episodes": [
            {"title": "Revolutionizing Cybersecurity with Greg Brockman", "podcast": "No Priors",
             "date": "15 Oct 2026"},
        ]}]),
        encoding="utf-8",
    )  # fmt: skip
    renamed = _feed("No Priors", "https://www.youtube.com/@NoPriorsPodcast",
                    [("yt:AwuTTOJGEi0", "The Changing Physics of Cybersecurity")])  # fmt: skip
    collections = load_reference_collections(source)

    unpinned = ReferenceCollectionImporter(database, prefetched={"No Priors": [renamed]})
    assert unpinned.run(collections, apply=False)["episodes_resolved"] == 0

    pinned = ReferenceCollectionImporter(
        database,
        prefetched={"No Priors": [renamed]},
        pins={"No Priors": {"Revolutionizing Cybersecurity with Greg Brockman": "yt:AwuTTOJGEi0"}},
    )
    report = pinned.run(collections, apply=True)
    assert report["episodes_resolved"] == 1 and report["published"] == 1


def test_the_collections_index_can_list_every_published_collection(tmp_path):
    from tests.api.support import seeded_client

    client = seeded_client(tmp_path)
    database = Database(tmp_path / "library.sqlite3")
    episode_ids = (
        SQLitePublicCorpusStore(database)
        .sync_catalog(
            _feed("Show", "https://feed.example/show", [("e-1", "One")]),
            discovery_source="reference-collection",
            processing_policy="metadata_only",
        )
        .episode_ids
    )
    store = SQLiteDiscoveryCollectionStore(database)
    for position in range(1, 43):
        store.replace_editorial_collection(
            collection_id=f"ref-{position}", name=f"合集 {position}",
            episode_ids=tuple(episode_ids), sort_order=position,
        )  # fmt: skip

    assert len(client.get("/api/discovery/collections").json()) == 20, "API default"
    listed = client.get("/api/discovery/collections", params={"limit": 100}).json()
    assert [item["id"] for item in listed] == [f"ref-{n}" for n in range(1, 43)]


def test_similar_titles_and_same_day_parts_are_never_merged():
    from podcast_news_lab.discovery.reference_collections import ReferenceEpisode, _matches

    feed = _feed("Acquired", "https://feed.example/acquired", [
        ("vol-2", "Microsoft Volume II"), ("vol-1", "Microsoft Volume I"),
        ("brk-p2", "2023-Part 2-BRK Annual Shareholders Meeting"),
        ("brk-p1", "2023-Part 1-BRK Annual Shareholders Meeting"),
    ])  # fmt: skip
    wanted = [
        ReferenceEpisode("Microsoft Volume I", "Acquired", None),
        ReferenceEpisode("Microsoft Volume II", "Acquired", None),
        ReferenceEpisode("2023-Part 1-BRK Annual Shareholders Meeting", "Acquired", None),
        ReferenceEpisode("2023-Part 2-BRK Annual Shareholders Meeting", "Acquired", None),
    ]
    assert [record.episode_key for _, record in _matches(wanted, feed)] == [
        "vol-1", "vol-2", "brk-p1", "brk-p2"
    ]  # fmt: skip


def test_a_part_already_matched_in_the_catalog_is_not_claimed_again(tmp_path):
    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    part_two = "2023-Part 2-BRK Annual Shareholders Meeting"
    SQLitePublicCorpusStore(database).sync_catalog(
        _feed("BRK", "https://feed.example/brk", [("brk-p2", part_two)]),
        discovery_source="reference-collection",
        processing_policy="metadata_only",
    )
    source = tmp_path / "captured.json"
    source.write_text(
        json.dumps([{"id": "17", "card": ["BRK Annual", "Since 2020"], "episodes": [
            {"title": "2023-Part 2-BRK Annual Shareholders Meeting", "podcast": "BRK",
             "date": "15 May 2023"},
            {"title": "2023-Part 1-BRK Annual Shareholders Meeting", "podcast": "BRK",
             "date": "15 May 2023"},
        ]}]),
        encoding="utf-8",
    )  # fmt: skip
    # A feed subset that only carries Part 2 must not satisfy Part 1.
    only_part_two = _feed("BRK", "https://feed.example/brk", [("brk-p2", part_two)])
    report = ReferenceCollectionImporter(database, prefetched={"BRK": [only_part_two]}).run(
        load_reference_collections(source), apply=True
    )
    assert report["collections"][0]["resolved"] == 1
    assert report["unresolved_shows"] == [
        {"podcast": "BRK", "error": "1 wanted episodes not in any feed"}
    ]
