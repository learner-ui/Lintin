from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.web_api import JobManager
from tests.api.support import seeded_client


def configure_ai(client) -> int:  # noqa: ANN001 - test helper keeps the HTTP fixture readable
    response = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "测试 LLM",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "knowledge-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert response.status_code == 200, response.text
    return int(client.get("/api/ai/providers").json()[0]["id"])


def test_ai_only_retry_uses_existing_transcript_without_submitting_asr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202 - narrow JobManager seam
        del self
        captured.update(kwargs)
        return "ai-only-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path, secret_store=MemorySecretStore("llm-key"))
    provider_id = configure_ai(client)

    response = client.post(
        "/api/episodes/1/process-ai",
        json={"provider_id": provider_id},
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "job_id": "ai-only-job",
        "kind": "EPISODE_AI_PIPELINE",
        "status": "PENDING",
        "deduplicated": False,
    }
    assert captured["kind"] == "EPISODE_AI_PIPELINE"
    assert captured["command"] is None
    assert captured["episode_id"] == 1
    assert callable(captured["after_success"])
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0


def test_ai_only_retry_rejects_when_corrected_transcript_is_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_launch(self, **kwargs):  # noqa: ANN001, ANN202
        raise AssertionError(f"job must not be launched: {kwargs}")

    monkeypatch.setattr(JobManager, "launch", fail_launch)
    client = seeded_client(tmp_path, secret_store=MemorySecretStore("llm-key"))
    provider_id = configure_ai(client)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "DELETE FROM artifacts WHERE episode_id=1 AND kind='transcript_corrected'"
        )

    response = client.post(
        "/api/episodes/1/process-ai",
        json={"provider_id": provider_id},
    )

    assert response.status_code == 409
    assert "existing successful corrected transcript" in response.text


def test_ai_only_retry_reuses_active_job_without_duplicate_submission(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail_launch(self, **kwargs):  # noqa: ANN001, ANN202
        raise AssertionError(f"active job must be reused: {kwargs}")

    monkeypatch.setattr(JobManager, "launch", fail_launch)
    client = seeded_client(tmp_path, secret_store=MemorySecretStore("llm-key"))
    provider_id = configure_ai(client)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, episode_id, kind, status, command_json, created_at
            ) VALUES ('existing-ai-job', 1, 'EPISODE_AI_PIPELINE', 'PENDING', '[]',
                      '2026-09-06T00:00:00+00:00')
            """
        )

    response = client.post(
        "/api/episodes/1/process-ai",
        json={"provider_id": provider_id},
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "job_id": "existing-ai-job",
        "kind": "EPISODE_AI_PIPELINE",
        "status": "PENDING",
        "deduplicated": True,
    }
