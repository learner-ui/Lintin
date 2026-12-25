from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.db import Database
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore
from podcast_news_lab.search.public_feed_store import SQLitePublicFeedStore


def _feed() -> FeedResult:
    return FeedResult(
        podcast=PodcastRecord(
            title="Public Fixture",
            feed_url="https://public.example/feed.xml",
            resolved_at=datetime.now(UTC),
        ),
        episodes=[
            EpisodeRecord(
                guid="public-one",
                episode_key="public-one",
                title="Public episode",
                published_at=datetime.now(UTC),
                enclosure_url="https://public.example/one.mp3",
                rss_item_hash="public-hash-one",
            )
        ],
        requested_count=1,
        available_count=1,
    )


def test_feed_sync_scheduler_migration_preserves_existing_validator_state(
    tmp_path,
) -> None:
    database_path = tmp_path / "upgrade.sqlite3"
    migrations = Path(__file__).resolve().parents[2] / "migrations"
    connection = sqlite3.connect(database_path)
    connection.row_factory = sqlite3.Row
    try:
        for migration in sorted(migrations.glob("*.sql")):
            if migration.name >= "021_public_feed_sync_scheduler.sql":
                break
            connection.executescript(migration.read_text(encoding="utf-8"))
        podcast_id = connection.execute(
            """
            INSERT INTO podcasts(title, feed_url, resolved_at)
            VALUES ('Legacy feed', 'https://legacy.example/feed.xml',
                    '2026-08-20T00:00:00+00:00')
            """
        ).lastrowid
        connection.execute(
            """
            INSERT INTO feed_sync_states(
                podcast_id, status, etag, last_modified, last_checked_at,
                last_success_at, next_check_at, consecutive_failures,
                error_message, updated_at
            ) VALUES (?, 'SUCCEEDED', '"legacy-v1"',
                      'Wed, 20 Aug 2026 00:00:00 GMT',
                      '2026-08-20T00:00:00+00:00',
                      '2026-08-20T00:00:00+00:00',
                      '2026-08-20T06:00:00+00:00', 0, NULL,
                      '2026-08-20T00:00:00+00:00')
            """,
            (podcast_id,),
        )
        connection.commit()

        connection.executescript(
            (migrations / "021_public_feed_sync_scheduler.sql").read_text(
                encoding="utf-8"
            )
        )
        row = connection.execute("SELECT * FROM feed_sync_states").fetchone()
    finally:
        connection.close()

    assert row["source_url"] == "https://legacy.example/feed.xml"
    assert row["resolved_feed_url"] == "https://legacy.example/feed.xml"
    assert row["podcast_id"] == podcast_id
    assert row["etag"] == '"legacy-v1"'
    assert row["last_modified"] == "Wed, 20 Aug 2026 00:00:00 GMT"
    assert row["status"] == "SUCCEEDED"


def test_public_catalog_sync_does_not_leak_into_library(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    store = SQLitePublicCorpusStore(database)

    result = store.sync_catalog(_feed())

    with database.connect() as connection:
        memberships = connection.execute(
            """
            SELECT corpus.slug, membership.processing_status,
                   membership.processing_policy, membership.discovery_source
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE membership.episode_id=?
            """,
            (result.episode_ids[0],),
        ).fetchall()
        podcast_memberships = connection.execute(
            """
            SELECT corpus.slug, membership.discovery_source
            FROM corpus_podcast_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE membership.podcast_id=?
            """,
            (result.podcast_id,),
        ).fetchall()
        feed_source_count = connection.execute(
            "SELECT COUNT(*) FROM feed_sync_states"
        ).fetchone()[0]

    assert [dict(row) for row in memberships] == [
        {
            "slug": "public",
            "processing_status": "CATALOGED",
            "processing_policy": "eager",
            "discovery_source": "rss",
        }
    ]
    assert [dict(row) for row in podcast_memberships] == [
        {"slug": "public", "discovery_source": "rss"}
    ]
    assert feed_source_count == 0


def test_feed_source_can_record_failure_before_a_podcast_exists(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    store = SQLitePublicFeedStore(database)

    source = store.register("https://broken.example/feed.xml")
    claimed = store.claim(
        source.id,
        lease_owner="metadata-worker",
        lease_seconds=300,
    )
    failed = store.fail(
        source.id,
        "upstream returned 503",
        retry_delay_seconds=60,
        http_status=503,
    )

    assert claimed is not None
    assert claimed.status == "RUNNING"
    assert claimed.podcast_id is None
    assert failed.status == "RETRY_WAIT"
    assert failed.podcast_id is None
    assert failed.last_http_status == 503
    assert failed.consecutive_failures == 1
    assert failed.next_check_at is not None
    assert failed.lease_owner is None
    assert failed.error_message == "upstream returned 503"


def test_feed_source_claim_respects_due_time_active_lease_and_enabled_state(
    tmp_path,
) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    feed_store = SQLitePublicFeedStore(database)
    catalog_store = SQLitePublicCorpusStore(database)
    source = feed_store.register("https://public.example/feed.xml")

    first = feed_store.claim(
        source.id,
        lease_owner="worker-one",
        lease_seconds=300,
    )
    overlapping = feed_store.claim(
        source.id,
        lease_owner="worker-two",
        lease_seconds=300,
        force=True,
    )

    assert first is not None
    assert overlapping is None

    completed_catalog = catalog_store.sync_catalog(_feed())
    feed_store.complete(
        source.id,
        resolved_feed_url="https://public.example/feed.xml",
        podcast_id=completed_catalog.podcast_id,
        refresh_interval_seconds=3600,
        etag='"feed-v1"',
        last_modified="Wed, 03 Jun 2026 00:00:00 GMT",
        http_status=200,
        not_modified=False,
    )
    assert (
        feed_store.claim(
            source.id,
            lease_owner="too-early",
            lease_seconds=300,
        )
        is None
    )
    forced = feed_store.claim(
        source.id,
        lease_owner="manual-refresh",
        lease_seconds=300,
        force=True,
    )
    assert forced is not None
    assert forced.etag == '"feed-v1"'

    disabled = feed_store.set_enabled(source.id, enabled=False)
    assert disabled.enabled is False
    assert disabled.status == "IDLE"
    assert disabled.lease_owner is None
    assert (
        feed_store.claim(
            source.id,
            lease_owner="disabled-worker",
            lease_seconds=300,
            force=True,
        )
        is None
    )


def test_not_modified_completion_preserves_catalog_and_resets_failure(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    catalog_store = SQLitePublicCorpusStore(database)
    feed_store = SQLitePublicFeedStore(database)
    source = feed_store.register("https://public.example/feed.xml")
    catalog = catalog_store.sync_catalog(_feed())
    feed_store.complete(
        source.id,
        resolved_feed_url="https://public.example/feed.xml",
        podcast_id=catalog.podcast_id,
        refresh_interval_seconds=3600,
        etag='"feed-v1"',
        last_modified="Wed, 03 Jun 2026 00:00:00 GMT",
        http_status=200,
        not_modified=False,
    )
    feed_store.claim(
        source.id,
        lease_owner="metadata-worker",
        lease_seconds=300,
        force=True,
    )
    feed_store.fail(
        source.id,
        "temporary failure",
        retry_delay_seconds=0,
        http_status=503,
    )
    feed_store.claim(
        source.id,
        lease_owner="metadata-worker",
        lease_seconds=300,
    )

    completed = feed_store.complete(
        source.id,
        resolved_feed_url="https://public.example/feed.xml",
        podcast_id=catalog.podcast_id,
        refresh_interval_seconds=3600,
        etag='"feed-v1"',
        last_modified="Wed, 03 Jun 2026 00:00:00 GMT",
        http_status=304,
        not_modified=True,
    )

    assert completed.status == "SUCCEEDED"
    assert completed.last_http_status == 304
    assert completed.not_modified_count == 1
    assert completed.consecutive_failures == 0
    assert completed.error_message is None
    assert completed.etag == '"feed-v1"'
    assert completed.podcast_id == catalog.podcast_id
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM podcasts").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 1


def test_public_episode_job_claim_records_lease_and_membership_state(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    store = SQLitePublicCorpusStore(database)
    episode_id = store.sync_catalog(_feed()).episode_ids[0]

    job_id = store.queue_episode(episode_id, priority=50, max_attempts=3)
    claimed = store.claim_job(job_id, lease_owner="test-worker", lease_seconds=300)

    assert claimed is not None
    assert claimed["status"] == "RUNNING"
    assert claimed["stage"] == "FETCH_AUDIO"
    assert claimed["attempt"] == 1
    assert claimed["priority"] == 50
    assert claimed["lease_owner"] == "test-worker"
    assert claimed["lease_expires_at"] > claimed["heartbeat_at"]
    with database.connect() as connection:
        membership = connection.execute(
            """
            SELECT processing_status
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='public' AND membership.episode_id=?
            """,
            (episode_id,),
        ).fetchone()
    assert membership["processing_status"] == "PROCESSING"


def test_expired_public_job_lease_returns_to_retry_queue(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    store = SQLitePublicCorpusStore(database)
    episode_id = store.sync_catalog(_feed()).episode_ids[0]
    job_id = store.queue_episode(episode_id, priority=50, max_attempts=3)
    assert store.claim_job(job_id, lease_owner="lost-worker", lease_seconds=300)
    with database.transaction() as connection:
        connection.execute(
            """
            UPDATE processing_jobs
            SET lease_expires_at='2020-01-01T00:00:00+00:00'
            WHERE id=?
            """,
            (job_id,),
        )

    assert store.recover_expired_jobs() == (job_id,)
    reclaimed = store.claim_job(job_id, lease_owner="new-worker", lease_seconds=300)

    assert reclaimed is not None
    assert reclaimed["status"] == "RUNNING"
    assert reclaimed["attempt"] == 2
    assert reclaimed["lease_owner"] == "new-worker"
    assert reclaimed["error_message"] is None
