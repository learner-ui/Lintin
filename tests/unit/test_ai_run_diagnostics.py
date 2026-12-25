import json
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from podcast_news_lab.ai.provider_service import ConfiguredAIProvider
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.ai_provider import ProviderSettings
from podcast_news_lab.db import Database


def test_rejected_json_is_saved_for_offline_diagnosis_without_marking_success(tmp_path: Path):
    database = Database(tmp_path / "test.sqlite3")
    database.migrate()
    profile = AIProviderStore(database).ensure_defaults()[0]
    profile.update(model="fixture", api_mode="chat_completions", base_url="https://example.test/v1")
    configured = ConfiguredAIProvider(
        ProviderSettings(
            "Fixture", "https://example.test/v1", "chat_completions", "fixture", "default"
        ),
        profile,
        "private-key-never-in-snapshot",
    )
    calls = []
    response_text = '{"segments":'

    def respond(request):
        calls.append(request)
        return httpx.Response(200, json={"choices": [{"message": {"content": response_text}}]})

    service = AIRunService(
        AIRunStore(database),
        SimpleNamespace(configured=lambda **_: configured),
        tmp_path,
        transport=httpx.MockTransport(respond),
    )
    with pytest.raises(ValueError):
        service.run(
            task="transcript.cleanup", system="private system", user="input", json_output=True
        )
    with database.connect() as connection:
        row = connection.execute("SELECT status,output_json,output_path FROM ai_runs").fetchone()
    assert row["status"] == "FAILED"
    assert row["output_json"] is None
    snapshot = Path(row["output_path"])
    assert snapshot.is_relative_to(tmp_path / "ai")
    content = snapshot.read_text()
    assert json.loads(content)["response_text"] == response_text
    assert json.loads(content)["accepted"] is False
    assert "private-key-never-in-snapshot" not in content
    assert "private system" not in content
    assert snapshot.stat().st_mode & 0o777 == 0o600
    assert len(calls) == 1


@pytest.mark.parametrize(
    ("first_error", "retried"),
    [(httpx.ConnectError, True), (httpx.ConnectTimeout, True), (httpx.ReadTimeout, False)],
)
def test_a_request_that_never_connected_is_retried_once(
    tmp_path: Path, monkeypatch, first_error, retried
):
    from podcast_news_lab.ai import run_service

    monkeypatch.setattr(run_service, "CONNECT_RETRY_DELAY_SECONDS", 0)
    database = Database(tmp_path / "retry.sqlite3")
    database.migrate()
    profile = AIProviderStore(database).ensure_defaults()[0]
    configured = ConfiguredAIProvider(
        ProviderSettings("Fixture", "https://example.test/v1", "chat_completions", "m", "default"),
        profile,
        "key",
    )
    calls = []

    def respond(request):
        calls.append(request)
        if len(calls) == 1:
            raise first_error("network blip", request=request)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

    service = AIRunService(
        AIRunStore(database),
        SimpleNamespace(configured=lambda **_: configured),
        tmp_path,
        transport=httpx.MockTransport(respond),
    )
    if retried:
        assert service.run(task="ask", system="s", user="u")["output"] == "ok"
        assert len(calls) == 2
    else:
        # A read timeout may come after the provider started (and billed) the work.
        with pytest.raises(httpx.ReadTimeout):
            service.run(task="ask", system="s", user="u")
        assert len(calls) == 1


@pytest.mark.parametrize(("task", "budget"), [("knowledge", 32768), ("ask", None)])
def test_long_tasks_ask_the_provider_for_a_larger_output_budget(tmp_path: Path, task, budget):
    database = Database(tmp_path / "budget.sqlite3")
    database.migrate()
    profile = AIProviderStore(database).ensure_defaults()[0]
    configured = ConfiguredAIProvider(
        ProviderSettings("Fixture", "https://example.test/v1", "responses", "m", "default"),
        profile,
        "key",
    )
    payloads = []

    def respond(request):
        payload = json.loads(request.content)
        payloads.append(payload)
        if payload.get("stream"):
            events = [
                {"type": "response.output_text.delta", "delta": "{}"},
                {"type": "response.completed", "response": {"id": "r", "usage": {}}},
            ]
            body = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
            return httpx.Response(200, headers={"content-type": "text/event-stream"}, text=body)
        return httpx.Response(200, json={"id": "r", "output_text": "{}"})

    service = AIRunService(
        AIRunStore(database),
        SimpleNamespace(configured=lambda **_: configured),
        tmp_path,
        transport=httpx.MockTransport(respond),
    )
    service.run(task=task, system="s", user="u")
    assert payloads[0].get("max_output_tokens") == budget
