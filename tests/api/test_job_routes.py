from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from podcast_news_lab.jobs import query_service
from tests.api.support import seeded_client


@pytest.fixture(autouse=True)
def fixed_progress_clock(monkeypatch):
    monkeypatch.setattr(
        query_service, "_utc_now", lambda: datetime(2026, 8, 9, 0, 0, 31, tzinfo=UTC)
    )


def test_job_routes_map_unknown_resources_to_not_found(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    assert client.get("/api/jobs/missing").status_code == 404
    assert client.get("/api/episodes/999/processing").status_code == 404


def test_processing_job_reports_real_stage_with_elapsed_estimate(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, episode_id, kind, status, command_json, created_at, started_at
            ) VALUES ('job-progress', 1, 'LOCAL_ASR_DRAFT', 'RUNNING', '[]',
                      '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:01+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'audio', '/tmp/episode.part', 'in_progress',
                    '2026-08-09T00:00:01+00:00')
            """
        )

    response = client.get("/api/jobs/job-progress")

    assert response.status_code == 200
    assert response.json()["stage"] == "downloading_audio"
    assert response.json()["progress"] == 15
    assert response.json()["progress_is_estimate"] is True
    assert response.json()["elapsed_seconds"] == 30
    assert "command_json" not in response.json()
    assert client.get("/api/episodes/1/processing").json()["job_id"] == "job-progress"

    unconfirmed = client.post("/api/episodes/1/process", json={"mode": "draft"})
    assert unconfirmed.status_code == 422
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 1


def test_ai_pipeline_starts_with_cleanup_despite_prior_corrected_artifact(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, episode_id, kind, status, command_json, created_at, started_at
            ) VALUES ('knowledge-progress', 1, 'EPISODE_AI_PIPELINE', 'RUNNING', '[]',
                      '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:01+00:00')
            """
        )

    response = client.get("/api/jobs/knowledge-progress")

    assert response.status_code == 200
    assert response.json()["stage"] == "cleaning_transcript"
    assert response.json()["progress"] == 30


def test_episode_processing_reports_transcript_cleanup_batch_progress(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    client.get("/api/ai/providers")
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'transcript_raw', 'raw.json', 'succeeded', '2026-08-09T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, episode_id, kind, status, command_json, created_at, started_at
            ) VALUES ('cleanup-progress', 1, 'ASR_EPISODE_TRANSCRIPTION', 'RUNNING', '[]',
                      '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:01+00:00')
            """
        )
        provider_id = connection.execute("SELECT id FROM ai_providers LIMIT 1").fetchone()[0]
        for index, status in ((1, "SUCCEEDED"), (2, "SUCCEEDED"), (3, "RUNNING")):
            connection.execute(
                """
                INSERT INTO ai_runs(
                    id, task, episode_id, input_sha256, provider_id, provider_name,
                    base_url, api_mode, model, reasoning_effort, prompt_version, status,
                    started_at, citations_json
                ) VALUES (?, 'transcript.cleanup', 1, ?, ?, 'fixture', 'https://example.test',
                          'responses', 'fixture-model', 'default',
                          'transcript-cleanup-v4-multilingual-context', ?, ?, ?)
                """,
                (
                    f"cleanup-run-{index}",
                    f"cleanup-input-{index}",
                    provider_id,
                    status,
                    f"2026-08-09T00:00:0{index + 1}+00:00",
                    json.dumps([{"batch_index": index, "batch_count": 5}]),
                ),
            )

    response = client.get("/api/jobs/cleanup-progress")

    assert response.status_code == 200
    payload = response.json()
    assert payload["stage"] == "cleaning_transcript"
    assert payload["progress"] == 15
    assert payload["stage_detail"] == "第 3/5 批"
    assert payload["batch_index"] == 3
    assert payload["batch_count"] == 5
    assert payload["batch_completed"] == 2


def test_episode_processing_reports_knowledge_map_progress(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    client.get("/api/ai/providers")
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'transcript_raw', 'raw.json', 'succeeded', '2026-08-09T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, episode_id, kind, status, command_json, created_at, started_at
            ) VALUES ('knowledge-progress', 1, 'ASR_EPISODE_TRANSCRIPTION', 'RUNNING', '[]',
                      '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:01+00:00')
            """
        )
        provider_id = connection.execute("SELECT id FROM ai_providers LIMIT 1").fetchone()[0]
        connection.execute(
            """
            INSERT INTO ai_runs(
                id, task, episode_id, input_sha256, provider_id, provider_name,
                base_url, api_mode, model, reasoning_effort, prompt_version, status,
                started_at, citations_json
            ) VALUES ('knowledge-cleanup-done', 'transcript.cleanup', 1, ?, ?, 'fixture',
                      'https://example.test', 'responses', 'fixture-model', 'default',
                      'transcript-cleanup-v4-multilingual-context', 'SUCCEEDED', ?, ?)
            """,
            (
                "knowledge-cleanup-input",
                provider_id,
                "2026-08-09T00:00:02+00:00",
                json.dumps([{"batch_index": 1, "batch_count": 1}]),
            ),
        )
        for index, status in ((1, "SUCCEEDED"), (2, "RUNNING")):
            connection.execute(
                """
                INSERT INTO ai_runs(
                    id, task, episode_id, input_sha256, provider_id, provider_name,
                    base_url, api_mode, model, reasoning_effort, prompt_version, status,
                    started_at, citations_json
                ) VALUES (?, 'knowledge.map', 1, ?, ?, 'fixture', 'https://example.test',
                          'responses', 'fixture-model', 'default',
                          'episode-knowledge-v1-map-bounded', ?, ?, ?)
                """,
                (
                    f"knowledge-map-run-{index}",
                    f"knowledge-map-input-{index}",
                    provider_id,
                    status,
                    f"2026-08-09T00:00:0{index + 1}+00:00",
                    json.dumps(
                        [
                            {
                                "phase": "map",
                                "chunk_index": index,
                                "chunk_count": 2,
                            }
                        ]
                    ),
                ),
            )

    response = client.get("/api/jobs/knowledge-progress")

    assert response.status_code == 200
    payload = response.json()
    assert payload["stage"] == "generating_knowledge"
    assert payload["progress"] == 15
    assert payload["activity"] == "drafting_content"
    assert payload["stage_detail"] == "第 2/2 批"
    assert payload["batch_index"] == 2
    assert payload["batch_count"] == 2
    assert payload["batch_completed"] == 1


def test_episode_processing_returns_latest_succeeded_attempt(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.executemany(
            """
            INSERT INTO processing_jobs(
                id, episode_id, kind, status, command_json, created_at, finished_at
            ) VALUES (?, 1, 'ASR_EPISODE_TRANSCRIPTION', ?, '[]', ?, ?)
            """,
            [
                (
                    "old-failed-attempt",
                    "FAILED",
                    "2026-08-09T00:00:00+00:00",
                    "2026-08-09T00:01:00+00:00",
                ),
                (
                    "new-succeeded-attempt",
                    "SUCCEEDED",
                    "2026-08-09T00:02:00+00:00",
                    "2026-08-09T00:03:00+00:00",
                ),
            ],
        )

    response = client.get("/api/episodes/1/processing")

    assert response.status_code == 200
    assert response.json()["job_id"] == "new-succeeded-attempt"
    assert response.json()["stage"] == "completed"


def test_progress_ignores_previous_attempts_and_benchmarks_and_keeps_retry_batches(tmp_path):
    client = seeded_client(tmp_path)
    client.get("/api/ai/providers")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """INSERT INTO processing_jobs(id, episode_id, kind, status, command_json,
               created_at, started_at) VALUES ('reading', 1, 'EPISODE_AI_PIPELINE',
               'RUNNING', '[]', '2026-08-09T00:00:10Z', '2026-08-09T00:00:10Z')"""
        )
        provider_id = connection.execute("SELECT id FROM ai_providers LIMIT 1").fetchone()[0]
        for index, (task, status, timestamp, batch) in enumerate([
            ("knowledge", "SUCCEEDED", "2026-08-09T00:00:09+00:00", {}),
            ("knowledge.edit", "FAILED", "2026-08-09T00:00:11+00:00", {"batch_index": 1}),
            ("knowledge.edit", "SUCCEEDED", "2026-08-09T00:00:12+00:00", {"batch_index": 1}),
            ("knowledge.edit", "RUNNING", "2026-08-09T00:00:13+00:00", {"batch_index": 2}),
            ("benchmark.knowledge", "SUCCEEDED", "2026-08-09T00:00:14+00:00", {}),
        ]):
            connection.execute(
                """INSERT INTO ai_runs(id, task, episode_id, input_sha256, provider_id,
                   provider_name, base_url, api_mode, model, reasoning_effort, prompt_version,
                   status, started_at, citations_json) VALUES (?, ?, 1, ?, ?, 'fixture',
                   'https://example.test', 'responses', 'fixture', 'default', 'fixture', ?, ?, ?)
                """,
                (f"scope-{index}", task, str(index), provider_id, status, timestamp,
                 json.dumps([{**batch, "batch_count": 3}])),
            )
    result = client.get("/api/jobs/reading").json()
    assert result["activity"] == "editing_content"
    assert result["batch_index"] == 2
    assert result["batch_count"] == 3
    assert result["batch_completed"] == 1
    assert result["progress"] == 21
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "UPDATE processing_jobs SET started_at='2026-08-09T00:00:31Z' WHERE id='reading'"
        )
    restarted = client.get("/api/jobs/reading").json()
    assert restarted["activity"] == "cleaning_transcript"
    assert restarted["progress"] == 0
    assert restarted["batch_completed"] is None


def test_completed_import_job_resolves_view_episode_from_request_provenance(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    request_url = "https://www.youtube.com/watch?v=Fuj-davSvdM"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO episode_import_metadata(
                episode_id, source_type, source_url, request_url, visibility,
                keywords_json, speakers_json, created_at, updated_at
            ) VALUES (1, 'youtube', ?, ?, 'private', '[]', '[]',
                      '2026-08-22T00:00:00+00:00', '2026-08-22T00:00:00+00:00')
            """,
            (request_url, request_url),
        )
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, kind, status, command_json, created_at, finished_at
            ) VALUES ('completed-import', 'IMPORT_PODCAST', 'SUCCEEDED', ?,
                      '2026-08-22T00:00:00+00:00', '2026-08-22T00:00:01+00:00')
            """,
            (json.dumps(["pnlab", "fetch", request_url, "--metadata-only"]),),
        )

    response = client.get("/api/jobs/completed-import")

    assert response.status_code == 200
    assert response.json()["result_episode_id"] == 1
    assert response.json()["result_podcast_id"] == 1
