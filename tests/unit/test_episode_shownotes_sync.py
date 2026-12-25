from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.episodes.shownotes_sync import (
    EpisodeShownotesSyncService,
    episode_identity_matches,
    shownotes_facts,
)
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord

SOURCE_FEED_URL = "https://www.xiaoyuzhoufm.com/podcast/source-podcast"
SEED_DETAIL_URL = "https://www.xiaoyuzhoufm.com/episode/source-seed"
NEW_DETAIL_URL = "https://www.xiaoyuzhoufm.com/episode/source-new"


def _podcast(feed_url: str) -> PodcastRecord:
    return PodcastRecord(
        title="声动早咖啡",
        author="声动活泼",
        feed_url=feed_url,
        resolved_at=datetime(2026, 9, 4, tzinfo=UTC),
    )


def _episode(
    key: str,
    title: str,
    published_at: datetime,
    duration_seconds: float,
    *,
    description: str,
    episode_url: str,
) -> EpisodeRecord:
    return EpisodeRecord(
        guid=key,
        episode_key=key,
        title=title,
        published_at=published_at,
        description=description,
        duration_seconds=duration_seconds,
        enclosure_url=f"https://cdn.example/{key}.mp3",
        enclosure_type="audio/mpeg",
        episode_url=episode_url,
        rss_item_hash=f"hash-{key}",
    )


def _feed(url: str, episodes: list[EpisodeRecord]) -> FeedResult:
    return FeedResult(
        podcast=_podcast(url),
        episodes=episodes,
        requested_count=len(episodes),
        available_count=len(episodes),
    )


def _seeded_database(tmp_path: Path) -> tuple[Database, int, int, int]:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast("https://example.com/feed.xml"))
    seed = _episode(
        "seed",
        "旧节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        900,
        description="<p>旧节目</p>",
        episode_url="https://example.com/seed",
    )
    candidate = _episode(
        "new",
        "咖啡豆｜新节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        967,
        description='<p>节目列表</p><img src="https://images.example/local.png">',
        episode_url="https://example.com/new",
    )
    seed_id, candidate_id = database.upsert_episodes(podcast_id, [seed, candidate])
    EpisodeShownotesStore(database).upsert_source(
        seed_id,
        source_type="xiaoyuzhou",
        source_url=SEED_DETAIL_URL,
        shownotes_html='<p><a href="https://example.com/old">旧节目</a></p>',
        fetched_at="2026-09-02T00:00:00+00:00",
    )
    return database, podcast_id, seed_id, candidate_id


def test_shownotes_sync_uses_a_verified_seed_and_persists_only_the_richer_detail(
    tmp_path: Path,
) -> None:
    database, podcast_id, _, candidate_id = _seeded_database(tmp_path)
    seed_source = _episode(
        "source-seed",
        "旧节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        900,
        description="<p>旧节目详情</p>",
        episode_url=SEED_DETAIL_URL,
    )
    source_candidate = _episode(
        "source-new",
        "咖啡豆 | 新节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        967,
        description="节目列表",
        episode_url=NEW_DETAIL_URL,
    )
    rich_detail = source_candidate.model_copy(
        update={
            "description": (
                '<p>节目列表：<a href="https://example.com/a">节目 A</a>、'
                '<a href="https://example.com/b">节目 B</a></p>'
                '<img src="https://images.example/source.png">'
            )
        }
    )
    calls: list[tuple[str, int, float]] = []

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        calls.append((url, limit, timeout_seconds))
        if url == SEED_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [seed_source])
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [source_candidate])
        if url == NEW_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [rich_detail])
        raise AssertionError(f"unexpected URL: {url}")

    report = EpisodeShownotesSyncService(
        EpisodeShownotesStore(database),
        fetcher=fetcher,
        timeout_seconds=7,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=[candidate_id],
        primary_feed_url="https://example.com/feed.xml",
    )

    assert report.status == "complete"
    assert report.matched_count == 1
    assert report.updated_episode_ids == (candidate_id,)
    assert [call[0] for call in calls] == [SEED_DETAIL_URL, SOURCE_FEED_URL, NEW_DETAIL_URL]
    assert all(call[2] == 7 for call in calls)
    with sqlite3.connect(database.path) as connection:
        stored_source = connection.execute(
            "SELECT source_url, shownotes_html FROM episode_shownotes_sources WHERE episode_id=?",
            (candidate_id,),
        ).fetchone()
        raw_description = connection.execute(
            "SELECT description FROM episodes WHERE id=?",
            (candidate_id,),
        ).fetchone()[0]
    assert stored_source == (NEW_DETAIL_URL, rich_detail.description)
    assert raw_description == '<p>节目列表</p><img src="https://images.example/local.png">'


def test_shownotes_sync_dry_run_audits_every_candidate_without_writing(
    tmp_path: Path,
) -> None:
    database, podcast_id, _, candidate_id = _seeded_database(tmp_path)
    seed_source = _episode(
        "source-seed",
        "旧节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        900,
        description="<p>旧节目详情</p>",
        episode_url=SEED_DETAIL_URL,
    )
    source_candidate = _episode(
        "source-new",
        "咖啡豆 | 新节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        967,
        description="节目列表",
        episode_url=NEW_DETAIL_URL,
    )
    rich_detail = source_candidate.model_copy(
        update={"description": '<p><a href="https://example.com/rich">完整说明</a></p>'}
    )

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        del limit, timeout_seconds
        if url == SEED_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [seed_source])
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [source_candidate]).model_copy(
                update={"available_count": 200}
            )
        if url == NEW_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [rich_detail])
        raise AssertionError(f"unexpected URL: {url}")

    report = EpisodeShownotesSyncService(
        EpisodeShownotesStore(database),
        fetcher=fetcher,
        max_candidates=None,
        source_list_limit=10_000,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=None,
        primary_feed_url="https://example.com/feed.xml",
        dry_run=True,
    )

    assert report.dry_run is True
    assert report.updated_episode_ids == ()
    assert report.would_update_episode_ids == (candidate_id,)
    assert report.source_episode_count == 1
    assert report.source_available_count == 200
    assert report.source_window_complete is False
    with sqlite3.connect(database.path) as connection:
        assert (
            connection.execute(
                "SELECT 1 FROM episode_shownotes_sources WHERE episode_id=?",
                (candidate_id,),
            ).fetchone()
            is None
        )


def test_direct_xiaoyuzhou_backfill_uses_the_stored_detail_url_outside_list_window(
    tmp_path: Path,
) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast(SOURCE_FEED_URL))
    candidate = _episode(
        "older",
        "列表窗口外的旧节目",
        datetime(2025, 1, 1, tzinfo=UTC),
        720,
        description="<p>简略说明</p>",
        episode_url=NEW_DETAIL_URL,
    )
    candidate_id = database.upsert_episodes(podcast_id, [candidate])[0]
    unrelated = _episode(
        "recent",
        "最近节目",
        datetime(2026, 9, 4, tzinfo=UTC),
        600,
        description="最近节目",
        episode_url=SEED_DETAIL_URL,
    )
    rich_detail = candidate.model_copy(
        update={"description": '<p><img src="https://images.example/older.png"></p>'}
    )
    calls: list[str] = []

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        del limit, timeout_seconds
        calls.append(url)
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [unrelated]).model_copy(update={"available_count": 300})
        if url == NEW_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [rich_detail])
        raise AssertionError(f"unexpected URL: {url}")

    report = EpisodeShownotesSyncService(
        EpisodeShownotesStore(database),
        fetcher=fetcher,
        max_candidates=None,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=None,
        primary_feed_url=SOURCE_FEED_URL,
        dry_run=True,
    )

    assert report.would_update_episode_ids == (candidate_id,)
    assert report.unmatched_episode_ids == ()
    assert calls == [SOURCE_FEED_URL, NEW_DETAIL_URL]


def test_shownotes_sync_rejects_a_detail_from_another_source_podcast(
    tmp_path: Path,
) -> None:
    database, podcast_id, _, candidate_id = _seeded_database(tmp_path)
    seed_source = _episode(
        "source-seed",
        "旧节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        900,
        description="旧节目",
        episode_url=SEED_DETAIL_URL,
    )
    source_candidate = _episode(
        "source-new",
        "咖啡豆 | 新节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        967,
        description="节目列表",
        episode_url=NEW_DETAIL_URL,
    )

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        del limit, timeout_seconds
        if url == SEED_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [seed_source])
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [source_candidate])
        if url == NEW_DETAIL_URL:
            return _feed(
                "https://www.xiaoyuzhoufm.com/podcast/another-podcast",
                [source_candidate],
            )
        raise AssertionError(f"unexpected URL: {url}")

    report = EpisodeShownotesSyncService(
        EpisodeShownotesStore(database),
        fetcher=fetcher,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=[candidate_id],
        primary_feed_url="https://example.com/feed.xml",
    )

    assert report.updated_episode_ids == ()
    assert report.rejected_episode_ids == (candidate_id,)
    assert report.failures == ()


def test_shownotes_sync_isolates_a_source_write_failure(tmp_path: Path) -> None:
    database, podcast_id, _, candidate_id = _seeded_database(tmp_path)
    seed_source = _episode(
        "source-seed",
        "旧节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        900,
        description="旧节目",
        episode_url=SEED_DETAIL_URL,
    )
    source_candidate = _episode(
        "source-new",
        "咖啡豆 | 新节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        967,
        description='<p><a href="https://example.com/rich">完整说明</a></p>',
        episode_url=NEW_DETAIL_URL,
    )

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        del limit, timeout_seconds
        if url == SEED_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [seed_source])
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [source_candidate])
        if url == NEW_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [source_candidate])
        raise AssertionError(f"unexpected URL: {url}")

    class FailingStore(EpisodeShownotesStore):
        def upsert_source(self, *args, **kwargs) -> None:  # noqa: ANN002, ANN003
            del args, kwargs
            raise sqlite3.OperationalError("simulated write failure")

    report = EpisodeShownotesSyncService(
        FailingStore(database),
        fetcher=fetcher,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=[candidate_id],
        primary_feed_url="https://example.com/feed.xml",
    )

    assert report.status == "failed"
    assert report.updated_episode_ids == ()
    assert report.skipped_episode_ids == (candidate_id,)
    assert report.failures == (
        f"episode {candidate_id}: source write failed: simulated write failure",
    )


def test_shownotes_store_lists_unbounded_backfill_candidates_and_counts(tmp_path: Path) -> None:
    database, podcast_id, _, candidate_id = _seeded_database(tmp_path)
    store = EpisodeShownotesStore(database)

    candidates = store.list_missing_candidates(
        podcast_id=podcast_id,
        episode_ids=None,
        limit=None,
    )
    podcasts = store.list_backfill_podcasts()

    assert [candidate.episode_id for candidate in candidates] == [candidate_id]
    assert candidates[0].episode_url == "https://example.com/new"
    assert [(podcast.podcast_id, podcast.missing_count) for podcast in podcasts] == [
        (podcast_id, 1)
    ]
    assert store.list_backfill_podcasts(podcast_id=podcast_id + 100) == []


def test_shownotes_sync_does_not_search_without_a_verified_source(tmp_path: Path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast("https://example.com/feed.xml"))
    candidate_id = database.upsert_episodes(
        podcast_id,
        [
            _episode(
                "new",
                "新节目",
                datetime(2026, 9, 3, tzinfo=UTC),
                600,
                description="<p>普通说明</p>",
                episode_url="https://example.com/new",
            )
        ],
    )[0]

    def unexpected_fetch(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        raise AssertionError("unconfigured podcasts must not trigger discovery")

    report = EpisodeShownotesSyncService(
        EpisodeShownotesStore(database),
        fetcher=unexpected_fetch,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=[candidate_id],
        primary_feed_url="https://example.com/feed.xml",
    )

    assert report.status == "not_configured"
    assert report.updated_episode_ids == ()


def test_shownotes_sync_rejects_an_identity_mismatch_before_detail_fetch(
    tmp_path: Path,
) -> None:
    database, podcast_id, _, candidate_id = _seeded_database(tmp_path)
    seed_source = _episode(
        "source-seed",
        "旧节目",
        datetime(2026, 9, 1, tzinfo=UTC),
        900,
        description="旧节目",
        episode_url=SEED_DETAIL_URL,
    )
    wrong_duration = _episode(
        "source-new",
        "咖啡豆｜新节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        1200,
        description="节目列表",
        episode_url=NEW_DETAIL_URL,
    )
    calls: list[str] = []

    def fetcher(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
        del limit, timeout_seconds
        calls.append(url)
        if url == SEED_DETAIL_URL:
            return _feed(SOURCE_FEED_URL, [seed_source])
        if url == SOURCE_FEED_URL:
            return _feed(SOURCE_FEED_URL, [wrong_duration])
        raise AssertionError("mismatched list entries must not fetch a detail page")

    report = EpisodeShownotesSyncService(
        EpisodeShownotesStore(database),
        fetcher=fetcher,
    ).sync(
        podcast_id=podcast_id,
        episode_ids=[candidate_id],
        primary_feed_url="https://example.com/feed.xml",
    )

    assert report.status == "complete"
    assert report.matched_count == 0
    assert report.skipped_episode_ids == (candidate_id,)
    assert calls == [SEED_DETAIL_URL, SOURCE_FEED_URL]


def test_shownotes_identity_and_facts_use_safe_projected_content() -> None:
    local = _episode(
        "local",
        "咖啡豆｜新 节目",
        datetime(2026, 9, 3, 23, tzinfo=UTC),
        967,
        description="",
        episode_url="https://example.com/local",
    )
    source = _episode(
        "source",
        "咖啡豆 | 新节目",
        datetime(2026, 9, 3, 23, 2, tzinfo=UTC),
        969,
        description="",
        episode_url=NEW_DETAIL_URL,
    )

    assert episode_identity_matches(local, source)
    assert shownotes_facts(
        '<a href="javascript:alert(1)">坏链接</a>'
        '<a href="https://example.com/good">好链接</a>'
        '<img src="data:image/png;base64,AAAA">'
        '<img src="https://images.example/good.png">'
    ) == shownotes_facts(
        '<a href="https://example.com/good">好链接</a>'
        '<img src="https://images.example/good.png">'
        "坏链接"
    )
