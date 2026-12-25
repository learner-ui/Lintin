from __future__ import annotations

import hashlib
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord, TranscriptSegment


def _podcast() -> PodcastRecord:
    return PodcastRecord(
        title="Test",
        feed_url="https://example.com/feed.xml",
        resolved_at=datetime.now(UTC),
    )


def _episode(title: str = "One") -> EpisodeRecord:
    return EpisodeRecord(
        guid=None,
        episode_key="sha256:stable",
        title=title,
        published_at=datetime.now(UTC),
        enclosure_url="https://example.com/audio.mp3",
        rss_item_hash="hash",
    )


def test_migration_and_episode_unique_constraint(tmp_path) -> None:
    database = Database(tmp_path / "test.sqlite3")
    assert database.migrate() == [
        "001_initial.sql",
        "002_web_app.sql",
        "003_rebuild_segment_search.sql",
        "004_library_lists.sql",
        "005_ai_provider.sql",
        "006_ai_provider_profiles.sql",
        "007_queue_order.sql",
        "008_clip_lists.sql",
        "009_podcast_search_corpus.sql",
        "010_podcast_search_corpus_fixups.sql",
        "011_public_discovery_catalog.sql",
        "012_discovery_snapshot_failures.sql",
        "013_editorial_discovery_collections.sql",
        "014_editorial_collection_episodes.sql",
        "015_asr_provider_profiles.sql",
        "016_asr_run_audit.sql",
        "017_asr_episode_runs.sql",
        "018_podcast_user_state.sql",
        "019_enable_deepinfra_asr.sql",
        "020_enable_assemblyai_asr.sql",
        "021_public_feed_sync_scheduler.sql",
        "022_add_tingwu_asr.sql",
        "023_podcast_following_state.sql",
        "024_episode_import_metadata.sql",
        "025_youtube_discovery_snapshots.sql",
        "026_import_provenance_and_visibility.sql",
        "027_episode_import_image.sql",
        "028_episode_inbox_state.sql",
        "029_user_episode_processing_requests.sql",
        "030_podcast_following_opt_in.sql",
        "031_library_episode_partitions.sql",
        "032_user_import_provenance.sql",
        "033_episode_shownotes_sources.sql",
        "034_episode_read_state.sql",
        "035_episode_library_membership_state.sql",
        "036_episode_chat_history.sql",
        "037_episode_image.sql",
        "038_youtube_description_refresh.sql",
        "039_youtube_catalog_quarantine.sql",
        "040_podcast_catalog_history.sql",
        "041_podcast_content_language.sql",
        "042_list_identity.sql",
        "043_list_shares.sql",
        "044_clip_shares.sql",
        "045_clip_summaries.sql",
        "046_list_names_by_kind.sql",
        "047_youtube_history_selection.sql",
        "048_accounts.sql",
        "049_user_scoped_personal_data.sql",
        "050_episode_private_access.sql",
        "051_user_upload_quota.sql",
        "052_user_credits_and_ledger.sql",
        "053_add_ask_question_action_type.sql",
        "054_podcast_popularity.sql",
        "055_user_scoped_runs_jobs_and_ai_use.sql",
        "056_ai_provider_key_pool.sql",
        "057_guest_preview_and_signup.sql",
        "058_account_credentials_and_erasure.sql",
        "059_erasure_file_identity.sql",
        "060_playback_checkpoints.sql",
        "061_admin_user_management.sql",
    ]
    assert database.migrate() == []
    podcast_id = database.upsert_podcast(_podcast())
    database.initialize_podcast_state(podcast_id, following=True)
    first_id = database.upsert_episodes(podcast_id, [_episode("One")])[0]
    second_id = database.upsert_episodes(podcast_id, [_episode("Updated")])[0]
    assert first_id == second_id
    rows = database.episode_rows([first_id])
    assert rows[0]["title"] == "Updated"
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 1
        deepinfra = connection.execute(
            "SELECT adapter_status FROM asr_provider_profiles WHERE builtin_key='deepinfra'"
        ).fetchone()
        assemblyai = connection.execute(
            """
            SELECT adapter_status, selected_model
            FROM asr_provider_profiles WHERE builtin_key='assemblyai'
            """
        ).fetchone()
        tingwu = connection.execute(
            """
            SELECT adapter_status, selected_model, enabled
            FROM asr_provider_profiles WHERE builtin_key='tingwu'
            """
        ).fetchone()
        podcast_state_columns = {
            row["name"]: row for row in connection.execute("PRAGMA table_info(user_podcast_state)")
        }
        user_processing_columns = {
            row["name"]: row
            for row in connection.execute("PRAGMA table_info(user_episode_processing_requests)")
        }
        assert set(user_processing_columns) == {
            "asr_run_id",
            "episode_id",
            "actor_scope",
            "mode",
            "include_ai",
            "requested_at",
            "user_id",
        }
        import_metadata_columns = {
            row["name"]: row
            for row in connection.execute("PRAGMA table_info(episode_import_metadata)")
        }
        shownotes_source_columns = {
            row["name"]: row
            for row in connection.execute("PRAGMA table_info(episode_shownotes_sources)")
        }
        episode_state = connection.execute(
            "SELECT in_inbox, last_played_at FROM user_episode_state WHERE episode_id=?",
            (first_id,),
        ).fetchone()
    assert deepinfra["adapter_status"] == "available"
    assert dict(assemblyai) == {
        "adapter_status": "available",
        "selected_model": "universal-3-5-pro",
    }
    assert dict(tingwu) == {
        "adapter_status": "available",
        "selected_model": "tingwu-offline-2023-09-30",
        "enabled": 0,
    }
    assert podcast_state_columns["following"]["notnull"] == 1
    assert podcast_state_columns["following"]["dflt_value"] == "0"
    assert import_metadata_columns["keywords_json"]["dflt_value"] == "'[]'"
    assert import_metadata_columns["request_origin"]["dflt_value"] == "'unknown'"
    assert set(shownotes_source_columns) == {
        "episode_id",
        "source_type",
        "source_url",
        "shownotes_html",
        "shownotes_sha256",
        "fetched_at",
    }
    assert episode_state["in_inbox"] == 1
    assert episode_state["last_played_at"] is None

    with database.connect() as connection:
        connection.execute(
            "UPDATE user_episode_state SET in_inbox=0 WHERE episode_id=?",
            (first_id,),
        )
    database.upsert_episodes(podcast_id, [_episode("Still dismissed")])
    with database.connect() as connection:
        preserved_inbox = connection.execute(
            "SELECT in_inbox FROM user_episode_state WHERE episode_id=?",
            (first_id,),
        ).fetchone()["in_inbox"]
    assert preserved_inbox == 0

    unfollowed_podcast = _podcast().model_copy(
        update={"title": "Unfollowed", "feed_url": "https://example.com/unfollowed.xml"}
    )
    unfollowed_podcast_id = database.upsert_podcast(unfollowed_podcast)
    database.initialize_podcast_state(unfollowed_podcast_id, following=False)
    with database.connect() as connection:
        initial_state = connection.execute(
            """
            SELECT starred, notifications_enabled, following
            FROM user_podcast_state WHERE podcast_id=?
            """,
            (unfollowed_podcast_id,),
        ).fetchone()
    assert dict(initial_state) == {
        "starred": 0,
        "notifications_enabled": 0,
        "following": 0,
    }

    unfollowed_episode = _episode("Not in inbox").model_copy(
        update={"episode_key": "sha256:unfollowed"}
    )
    unfollowed_episode_id = database.upsert_episodes(
        unfollowed_podcast_id,
        [unfollowed_episode],
    )[0]
    with database.connect() as connection:
        assert (
            connection.execute(
                "SELECT in_inbox FROM user_episode_state WHERE episode_id=?",
                (unfollowed_episode_id,),
            ).fetchone()
            is None
        )
        connection.execute(
            "UPDATE user_podcast_state SET following=1 WHERE podcast_id=?",
            (unfollowed_podcast_id,),
        )

    database.initialize_podcast_state(unfollowed_podcast_id, following=False)
    with database.connect() as connection:
        preserved_following = connection.execute(
            "SELECT following FROM user_podcast_state WHERE podcast_id=?",
            (unfollowed_podcast_id,),
        ).fetchone()["following"]
    assert preserved_following == 1

    followed_episode = _episode("New followed episode").model_copy(
        update={"episode_key": "sha256:followed-new"}
    )
    followed_episode_id = database.upsert_episodes(
        unfollowed_podcast_id,
        [followed_episode],
    )[0]
    with database.connect() as connection:
        assert (
            connection.execute(
                "SELECT in_inbox FROM user_episode_state WHERE episode_id=?",
                (followed_episode_id,),
            ).fetchone()["in_inbox"]
            == 1
        )

    database.upsert_episode_import_metadata(
        first_id,
        source_type="local_upload",
        source_url="/tmp/interview.m4a",
        request_url="https://local.invalid/upload/request-1",
        visibility="private",
        image_url="https://img.example/interview.jpg",
        keywords=["AI", "播客"],
        speakers=["主持人", "嘉宾"],
    )
    with database.connect() as connection:
        metadata = connection.execute(
            "SELECT * FROM episode_import_metadata WHERE episode_id=?",
            (first_id,),
        ).fetchone()
    assert metadata["source_type"] == "local_upload"
    assert metadata["source_url"] == "/tmp/interview.m4a"
    assert metadata["request_url"] == "https://local.invalid/upload/request-1"
    assert metadata["visibility"] == "private"
    assert metadata["image_url"] == "https://img.example/interview.jpg"
    assert metadata["keywords_json"] == '["AI", "播客"]'
    assert metadata["speakers_json"] == '["主持人", "嘉宾"]'

    rich_shownotes = '<p>完整说明 <a href="https://example.com/source">来源</a></p>'
    EpisodeShownotesStore(database).upsert_source(
        first_id,
        source_type="xiaoyuzhou",
        source_url="https://www.xiaoyuzhoufm.com/episode/source-1",
        shownotes_html=rich_shownotes,
        fetched_at="2026-09-04T00:00:00+00:00",
    )
    database.upsert_episode_import_metadata(
        first_id,
        source_type="local_upload",
        source_url="/tmp/refreshed.m4a",
        keywords=["更新"],
    )
    database.upsert_episodes(podcast_id, [_episode("RSS refreshed")])
    with database.connect() as connection:
        shownotes_source = connection.execute(
            "SELECT * FROM episode_shownotes_sources WHERE episode_id=?",
            (first_id,),
        ).fetchone()
        raw_description = connection.execute(
            "SELECT description FROM episodes WHERE id=?",
            (first_id,),
        ).fetchone()["description"]
    assert shownotes_source["source_type"] == "xiaoyuzhou"
    assert shownotes_source["source_url"].endswith("/episode/source-1")
    assert shownotes_source["shownotes_html"] == rich_shownotes
    assert (
        shownotes_source["shownotes_sha256"]
        == hashlib.sha256(rich_shownotes.encode("utf-8")).hexdigest()
    )
    assert shownotes_source["fetched_at"] == "2026-09-04T00:00:00+00:00"
    assert raw_description == ""


def test_following_opt_in_migration_preserves_only_explicit_or_legacy_follows(
    tmp_path: Path,
) -> None:
    database_path = tmp_path / "legacy.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        connection.executescript(
            """
            CREATE TABLE podcasts (id INTEGER PRIMARY KEY);
            CREATE TABLE search_corpora (
                id INTEGER PRIMARY KEY,
                slug TEXT NOT NULL UNIQUE
            );
            CREATE TABLE corpus_podcast_memberships (
                corpus_id INTEGER NOT NULL,
                podcast_id INTEGER NOT NULL,
                discovery_source TEXT NOT NULL,
                added_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL,
                PRIMARY KEY(corpus_id, podcast_id)
            );
            CREATE TABLE user_podcast_state (
                podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE,
                starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0, 1)),
                notifications_enabled INTEGER NOT NULL DEFAULT 0
                    CHECK(notifications_enabled IN (0, 1)),
                updated_at TEXT NOT NULL,
                following INTEGER NOT NULL DEFAULT 1 CHECK(following IN (0, 1))
            );

            INSERT INTO podcasts(id) VALUES (1), (2), (3), (4);
            INSERT INTO search_corpora(id, slug) VALUES (1, 'library'), (2, 'public');
            INSERT INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) VALUES
                (1, 1, 'legacy-library', '2026-08-01', '2026-08-01'),
                (2, 2, 'public-search', '2026-08-01', '2026-08-01'),
                (1, 3, 'legacy-library', '2026-08-01', '2026-08-01');
            INSERT INTO user_podcast_state(
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES
                (3, 0, 0, 0, '2026-08-01'),
                (4, 0, 0, 1, '2026-08-01');
            """
        )
        migration_path = (
            Path(__file__).resolve().parents[2] / "migrations" / "030_podcast_following_opt_in.sql"
        )
        connection.executescript(migration_path.read_text(encoding="utf-8"))
        rows = [
            (row["podcast_id"], row["following"])
            for row in connection.execute(
                "SELECT podcast_id, following FROM user_podcast_state ORDER BY podcast_id"
            )
        ]
        following_column = {
            row["name"]: row for row in connection.execute("PRAGMA table_info(user_podcast_state)")
        }["following"]

    assert rows == [(1, 1), (2, 0), (3, 0), (4, 1)]
    assert following_column["dflt_value"] == "0"


def test_context_managed_connection_closes_after_exit(tmp_path) -> None:
    database = Database(tmp_path / "test.sqlite3")
    database.migrate()

    with database.connect() as connection:
        assert connection.execute("SELECT 1").fetchone()[0] == 1

    with pytest.raises(sqlite3.ProgrammingError, match="closed database"):
        connection.execute("SELECT 1")


def test_tingwu_migration_upgrades_old_provider_check_without_losing_credentials(
    tmp_path,
) -> None:
    path = tmp_path / "old-asr.sqlite3"
    with sqlite3.connect(path) as connection:
        connection.executescript(
            """
            PRAGMA foreign_keys = ON;
            CREATE TABLE asr_provider_profiles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                builtin_key TEXT UNIQUE,
                provider_type TEXT NOT NULL
                    CHECK (provider_type IN ('elevenlabs', 'deepinfra', 'assemblyai', 'local')),
                display_name TEXT NOT NULL,
                base_url TEXT NOT NULL DEFAULT '',
                selected_model TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
                adapter_status TEXT NOT NULL CHECK (adapter_status IN ('available', 'planned')),
                capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(capabilities_json)),
                active_for_tasks_json TEXT NOT NULL DEFAULT '[]'
                    CHECK (json_valid(active_for_tasks_json)),
                last_probe_at TEXT,
                last_probe_status TEXT,
                last_probe_message TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE asr_provider_credentials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                profile_id INTEGER NOT NULL
                    REFERENCES asr_provider_profiles(id) ON DELETE CASCADE,
                secret_account TEXT NOT NULL UNIQUE,
                label TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            INSERT INTO asr_provider_profiles(
                builtin_key, provider_type, display_name, base_url, selected_model,
                enabled, adapter_status, capabilities_json, active_for_tasks_json,
                created_at, updated_at
            ) VALUES (
                'elevenlabs', 'elevenlabs', 'ElevenLabs', 'https://api.elevenlabs.io/v1',
                'scribe_v2', 0, 'available', '[]', '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            );
            INSERT INTO asr_provider_credentials(
                profile_id, secret_account, label, enabled, created_at, updated_at
            ) VALUES (
                1, 'existing-secret-account', 'Existing', 1,
                CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            );
            """
        )
        migration = (
            Path(__file__).resolve().parents[2] / "migrations" / "022_add_tingwu_asr.sql"
        ).read_text(encoding="utf-8")
        connection.executescript(migration)

        profiles = connection.execute(
            "SELECT provider_type FROM asr_provider_profiles ORDER BY id"
        ).fetchall()
        credentials = connection.execute(
            "SELECT secret_account FROM asr_provider_credentials"
        ).fetchall()
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]

    assert profiles == [("elevenlabs",), ("tingwu",)]
    assert credentials == [("existing-secret-account",)]
    assert integrity == "ok"


def test_search_corpus_migration_indexes_existing_and_new_segments(tmp_path) -> None:
    database = Database(tmp_path / "test.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast())
    episode_id = database.upsert_episodes(podcast_id, [_episode()])[0]

    with database.connect() as connection:
        membership = connection.execute(
            """
            SELECT corpus.slug, membership.processing_status
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE membership.episode_id=?
            """,
            (episode_id,),
        ).fetchone()
    assert dict(membership) == {"slug": "library", "processing_status": "CATALOGED"}

    database.replace_segments(
        episode_id,
        [
            TranscriptSegment(
                start_seconds=12.5,
                end_seconds=20.0,
                text="国际足联计划重新讨论世界杯商业权益安排。",
                confidence=0.99,
            )
        ],
    )

    with database.connect() as connection:
        chunk = connection.execute(
            "SELECT * FROM transcript_chunks WHERE episode_id=?",
            (episode_id,),
        ).fetchone()
        status = connection.execute(
            """
            SELECT processing_status
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='library' AND membership.episode_id=?
            """,
            (episode_id,),
        ).fetchone()[0]
        matches = connection.execute(
            """
            SELECT rowid FROM transcript_chunk_search
            WHERE transcript_chunk_search MATCH '国际足联'
            """
        ).fetchall()

    assert chunk["source_layer"] == "raw"
    assert chunk["index_version"] == "raw-segment-v1"
    assert chunk["start_seconds"] == 12.5
    assert status == "SEARCHABLE"
    assert [row[0] for row in matches] == [chunk["id"]]


def test_snapshot_is_stable_and_ordered(tmp_path) -> None:
    database = Database(tmp_path / "test.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast())
    episodes = [
        _episode("One"),
        _episode("Two").model_copy(update={"episode_key": "sha256:two"}),
    ]
    ids = database.upsert_episodes(podcast_id, episodes)
    run_id, snapshot_id = database.create_snapshot(podcast_id, ids, 100, 2)
    rows = database.latest_snapshot_rows()
    assert run_id
    assert snapshot_id == 1
    assert [row["id"] for row in rows] == ids


def test_partial_youtube_metadata_never_replaces_complete_description(tmp_path) -> None:
    database = Database(tmp_path / "youtube-description.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(_podcast())
    full = _episode().model_copy(update={"description": "Full description\n\nSecond paragraph"})
    episode_id = database.upsert_episodes(podcast_id, [full])[0]
    snippet = full.model_copy(update={"description": "Full desc..."})
    database.upsert_episodes(podcast_id, [snippet], description_is_partial=True)
    with database.connect() as connection:
        assert (
            connection.execute(
                "SELECT description FROM episodes WHERE id=?", (episode_id,)
            ).fetchone()[0]
            == full.description
        )
    edited = full.model_copy(update={"description": "Short but complete publisher edit"})
    database.upsert_episodes(podcast_id, [edited])
    with database.connect() as connection:
        assert (
            connection.execute(
                "SELECT description FROM episodes WHERE id=?", (episode_id,)
            ).fetchone()[0]
            == edited.description
        )
