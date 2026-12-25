from __future__ import annotations

import sqlite3
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.api.app import create_app as _create_hosted_app
from podcast_news_lab.db import Database
from podcast_news_lab.search.indexing import sync_corrected_transcript_chunks
from podcast_news_lab.web_api import create_app


def seeded_client(
    tmp_path: Path,
    *,
    secret_store: MemorySecretStore | None = None,
    ai_transport: httpx.BaseTransport | None = None,
    ask_retrieval_mode: str | None = None,
    entity_search=None,
    hosted_accounts=None,
) -> TestClient:
    database_path = tmp_path / "library.sqlite3"
    data_root = tmp_path / "data"
    transcript_dir = data_root / "transcripts"
    transcript_dir.mkdir(parents=True)
    corrected_path = transcript_dir / "1.corrected.md"
    corrected_path.write_text(
        "# 测试节目\n\n### 国际足联讨论商业权益\n\n国际足联计划重新讨论世界杯商业权益安排。\n",
        encoding="utf-8",
    )
    srt_path = transcript_dir / "1.srt"
    srt_path.write_text(
        "1\n00:00:12,500 --> 00:00:20,000\n国际足联计划重新讨论世界杯商业权益安排。\n",
        encoding="utf-8",
    )

    # Hosted composition is only reachable through the composition root, not the legacy shim.
    factory = create_app if hosted_accounts is None else _create_hosted_app
    extra = {} if hosted_accounts is None else {"hosted_accounts": hosted_accounts}
    app = factory(
        database_path=database_path,
        data_root=data_root,
        secret_store=secret_store,
        ai_transport=ai_transport,
        ask_retrieval_mode=ask_retrieval_mode,
        entity_search=entity_search,
        **extra,
    )
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, apple_collection_id, title, author, description, image_url,
                feed_url, resolved_at, raw_lookup_json
            ) VALUES (1, '123', '测试播客', '测试作者', '说明', NULL,
                      'https://example.com/feed.xml', '2026-08-09T00:00:00+00:00', '{}')
            """
        )
        connection.execute(
            """
            INSERT INTO user_podcast_state(user_id,
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES (1, 1, 0, 0, 1, '2026-08-09T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, guid, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, enclosure_type,
                enclosure_declared_length, episode_url, explicit, rss_item_hash,
                created_at, updated_at
            ) VALUES (
                1, 1, NULL, 'episode-key-1', '测试节目',
                '2026-08-09T00:00:00+00:00', '节目说明', 240,
                'https://example.com/audio.mp3', 'audio/mpeg', NULL, NULL, NULL,
                'rss-hash', '2026-08-09T00:00:00+00:00',
                '2026-08-09T00:00:00+00:00'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO artifacts(
                episode_id, kind, path, status, created_at
            ) VALUES (1, 'transcript_corrected', ?, 'succeeded',
                      '2026-08-09T00:00:00+00:00')
            """,
            (str(corrected_path),),
        )
        connection.execute(
            """
            INSERT INTO artifacts(
                episode_id, kind, path, status, created_at
            ) VALUES (1, 'transcript_srt', ?, 'succeeded',
                      '2026-08-09T00:00:00+00:00')
            """,
            (str(srt_path),),
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT id, 1, 'test', 'on_demand', 'CATALOGED',
                   '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:00+00:00'
            FROM search_corpora WHERE slug='library'
            """
        )
        connection.execute(
            """
            INSERT INTO user_episode_state(user_id, episode_id, in_inbox, updated_at)
            VALUES (1, 1, 1, '2026-08-09T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO segments(
                episode_id, start_seconds, end_seconds, text, confidence
            ) VALUES (1, 12.5, 20.0,
                      '国际足联计划重新讨论世界杯商业权益安排。', 0.99)
            """
        )
    if ask_retrieval_mode in {"shadow", "v2"}:
        sync_corrected_transcript_chunks(Database(database_path), data_root)
    return TestClient(app)


def record_user_processing(
    connection: sqlite3.Connection,
    episode_id: int,
    requested_at: str,
) -> None:
    job_id = f"library-process-job-{episode_id}"
    run_id = f"library-process-run-{episode_id}"
    connection.execute(
        """
        INSERT INTO processing_jobs(
            id, episode_id, kind, status, command_json, created_at, finished_at
        ) VALUES (?, ?, 'ASR_EPISODE_TRANSCRIPTION', 'SUCCEEDED', '{}', ?, ?)
        """,
        (job_id, episode_id, requested_at, requested_at),
    )
    connection.execute(
        """
        INSERT INTO asr_runs(
            id, processing_job_id, attempt, confirmation_id, purpose,
            provider_type, model, audio_sha256, config_sha256, status,
            request_outcome, safe_to_failover, audio_duration_seconds,
            network_request_performed, audio_uploaded, created_at, finished_at,
            episode_id
        ) VALUES (?, ?, 1, ?, 'EPISODE_TRANSCRIPTION', 'local', 'fixture',
                  ?, ?, 'SUCCEEDED', 'accepted', 0, 1, 0, 0, ?, ?, ?)
        """,
        (
            run_id,
            job_id,
            f"library-process-confirmation-{episode_id}",
            "a" * 64,
            "b" * 64,
            requested_at,
            requested_at,
            episode_id,
        ),
    )
    connection.execute(
        """
        INSERT INTO user_episode_processing_requests(
            asr_run_id, episode_id, actor_scope, mode, include_ai, requested_at
        ) VALUES (?, ?, 'local_user', 'faithful', 0, ?)
        """,
        (run_id, episode_id, requested_at),
    )
