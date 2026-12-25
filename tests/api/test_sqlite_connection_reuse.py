"""API & store tests for request-scoped SQLite connection sharing and N+1 elimination."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from unittest.mock import patch

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from tests.api.support import seeded_client


def test_episode_detail_and_list_avoid_per_row_or_per_port_connection_churn(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    db_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(db_path) as conn:
        for ep_id in (2, 3, 4):
            conn.execute(
                """
                INSERT INTO episodes(
                    id, podcast_id, episode_key, title, published_at, enclosure_url,
                    rss_item_hash, created_at, updated_at
                ) VALUES (?, 1, ?, ?, '2026-09-01T00:00:00+00:00',
                          'https://example.com/ep.mp3', ?, 'now', 'now')
                """,
                (ep_id, f"k-{ep_id}", f"节目 {ep_id}", f"h-{ep_id}"),
            )
            conn.execute(
                """
                INSERT INTO corpus_episode_memberships(
                    corpus_id, episode_id, discovery_source, processing_policy,
                    processing_status, added_at, last_seen_at
                )
                SELECT id, ?, 'test', 'on_demand', 'CATALOGED', 'now', 'now'
                FROM search_corpora WHERE slug='library'
                """,
                (ep_id,),
            )
        conn.execute(
            """
            INSERT INTO ai_runs(
                id, task, episode_id, input_sha256, provider_name, base_url, api_mode,
                model, reasoning_effort, prompt_version, status, started_at, output_json
            ) VALUES (
                'k-1', 'knowledge', 1, 'sha', 'fixture', 'http://localhost',
                'chat_completions', 'fixture', 'none', 'v1', 'SUCCEEDED', '2026-09-01', '{}'
            )
            """
        )

    real_connect = sqlite3.connect
    connect_calls = 0

    def spy_connect(*args, **kwargs):
        nonlocal connect_calls
        connect_calls += 1
        return real_connect(*args, **kwargs)

    with patch("podcast_news_lab.db.sqlite3.connect", side_effect=spy_connect):
        connect_calls = 0
        listing = client.get("/api/episodes").json()
        assert len(listing) == 4
        by_id = {row["id"]: row for row in listing}
        assert by_id[1]["workspace_ready"] is True
        assert by_id[2]["workspace_ready"] is False
        assert connect_calls == 1

        connect_calls = 0
        detail = client.get("/api/episodes/1")
        assert detail.status_code == 200
        assert detail.json()["quality"]["workspace_ready"] is True
        assert connect_calls == 1

    # Removing the corrected markdown file on disk immediately flips workspace_ready to False
    # without requiring extra SQLite connections.
    (tmp_path / "data" / "transcripts" / "1.corrected.md").unlink()
    listing_after = {row["id"]: row for row in client.get("/api/episodes").json()}
    assert listing_after[1]["workspace_ready"] is False


def test_discovery_home_shares_single_connection_and_latest_pushes_purged_check_to_sql(
    tmp_path: Path,
) -> None:
    _ = seeded_client(tmp_path)
    db_path = tmp_path / "library.sqlite3"
    db = Database(db_path)

    with sqlite3.connect(db_path) as conn:
        for ep_id, status, enclosure, finished in (
            (10, "purged", "https://cdn.example.com/10.mp3", "2026-10-03T00:00:00+00:00"),
            (11, "purged", "file:///not-remote.mp3", "2026-10-04T00:00:00+00:00"),
            (12, "purged", "https://cdn.example.com/12.mp3", "2026-10-02T00:00:00+00:00"),
        ):
            conn.execute(
                """
                INSERT INTO episodes(
                    id, podcast_id, episode_key, title, published_at, enclosure_url,
                    rss_item_hash, created_at, updated_at
                ) VALUES (?, 1, ?, ?, '2026-10-01T00:00:00+00:00', ?, ?, 'now', 'now')
                """,
                (ep_id, f"disc-{ep_id}", f"最新节目 {ep_id}", enclosure, f"dh-{ep_id}"),
            )
            conn.execute(
                """
                INSERT INTO artifacts(episode_id, kind, path, size_bytes, status, created_at)
                VALUES (?, 'audio', '', 1024, ?, 'now')
                """,
                (ep_id, status),
            )
            conn.execute(
                """
                INSERT INTO segments(episode_id, start_seconds, end_seconds, text)
                VALUES (?, 0.0, 5.0, '内容')
                """,
                (ep_id,),
            )
            conn.execute(
                """
                INSERT INTO transcript_chunks(
                    episode_id, position, start_seconds, end_seconds, text,
                    source_layer, index_version, created_at, updated_at
                ) VALUES (?, 0, 0.0, 5.0, '内容', 'corrected', 'test-v1', 'now', 'now')
                """,
                (ep_id,),
            )
            conn.execute(
                """
                INSERT INTO ai_runs(
                    id, task, episode_id, input_sha256, provider_name, base_url, api_mode,
                    model, reasoning_effort, prompt_version, status, started_at, finished_at
                ) VALUES (
                    ?, 'knowledge', ?, 'sha', 'fixture', 'http://localhost',
                    'chat_completions', 'fixture', 'none', 'v1', 'SUCCEEDED', ?, ?
                )
                """,
                (f"know-{ep_id}", ep_id, finished, finished),
            )

    store = SQLiteDiscoveryStore(db)
    real_connect = sqlite3.connect
    connect_calls = 0

    def spy_connect(*args, **kwargs):
        nonlocal connect_calls
        connect_calls += 1
        return real_connect(*args, **kwargs)

    is_file_calls = 0
    orig_is_file = Path.is_file

    def spy_is_file(self: Path) -> bool:
        nonlocal is_file_calls
        is_file_calls += 1
        return orig_is_file(self)

    with (
        patch("podcast_news_lab.db.sqlite3.connect", side_effect=spy_connect),
        patch.object(Path, "is_file", spy_is_file),
    ):
        home = store.home()
        assert connect_calls == 1
        # Episode 11 (purged without http/https enclosure) is filtered in SQL;
        # Episodes 10 and 12 (purged with https enclosure) require 0 Path.is_file() checks.
        assert [ep.id for ep in home.latest] == [10, 12]
        assert is_file_calls == 0
