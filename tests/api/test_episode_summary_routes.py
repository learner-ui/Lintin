from __future__ import annotations

import json
from typing import Any

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.episodes.summary_api import create_episode_summary_router
from tests.api.support import seeded_client


def _plan() -> dict[str, Any]:
    return {
        "summary_mode": "daily_digest",
        "thesis": "节目包含多项有序商业变化",
        "units": [
            {"order": 1, "role": "lead", "point": "第一项变化", "priority": "must"},
            {"order": 2, "role": "middle", "point": "第二项变化", "priority": "must"},
            {"order": 3, "role": "closing", "point": "结尾影响", "priority": "must"},
        ],
        "omit": [],
    }


def _summary() -> str:
    return "。".join(f"第{i}项变化" + "内容" * 26 for i in range(1, 6)) + "。"


def test_summary_preview_forwards_explicit_topic_profile():
    calls: list[dict[str, Any]] = []

    class StubSummaryService:
        def generate(self, episode_id: int, **kwargs: Any) -> dict[str, object]:
            calls.append({"episode_id": episode_id, **kwargs})
            return {
                "task": "summary_preview",
                "summary_profile": kwargs["summary_profile"],
            }

    app = FastAPI()
    app.include_router(
        create_episode_summary_router(
            StubSummaryService(),
            provider_error_detail=lambda _error: "provider failed",
        )
    )
    response = TestClient(app).post(
        "/api/episodes/7/summary-preview",
        json={
            "provider_id": 3,
            "summary_mode": "feature_lead",
            "summary_profile": "topic_route_v1",
        },
    )

    assert response.status_code == 200
    assert calls == [
        {
            "episode_id": 7,
            "provider_id": 3,
            "summary_mode": "feature_lead",
            "summary_profile": "topic_route_v1",
        }
    ]


def test_summary_preview_is_opt_in_audited_and_reused(tmp_path):
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        output = (
            _plan()
            if "摘要信息单元" in payload["instructions"]
            else {"summary": _summary()}
        )
        return httpx.Response(
            200,
            json={
                "output_text": json.dumps(output, ensure_ascii=False),
                "usage": {"input_tokens": 40, "output_tokens": 20},
            },
        )

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert configured.status_code == 200

    response = client.post(
        "/api/episodes/1/summary-preview",
        json={"provider_id": configured.json()["id"], "summary_mode": "daily_digest"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["task"] == "summary_preview"
    assert payload["summary_mode"] == "daily_digest"
    assert payload["output"]["summary"] == _summary()
    assert payload["prompt_versions"] == {
        "plan": "episode-summary-plan-v6-budgeted-closing-coverage",
        "render": "episode-summary-render-v6-budgeted-final-compression",
    }
    assert len(requests) == 2
    assert "摘要信息单元" in requests[0]["instructions"]
    assert "locked_summary_plan" in requests[1]["instructions"]
    run_tasks = {row["task"] for row in client.get("/api/ai/runs", params={"episode_id": 1}).json()}
    assert run_tasks == {"summary.plan", "summary.render"}

    repeated = client.post(
        "/api/episodes/1/summary-preview",
        json={"provider_id": configured.json()["id"], "summary_mode": "daily_digest"},
    )
    assert repeated.status_code == 200
    assert repeated.json()["output"]["summary"] == _summary()
    assert len(requests) == 2


def test_summary_preview_rejects_unknown_mode_before_provider_call(tmp_path):
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return httpx.Response(500)

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )

    response = client.post(
        "/api/episodes/1/summary-preview",
        json={"summary_mode": "not-a-mode"},
    )

    assert response.status_code == 422
    assert calls == []


def test_summary_preview_rejects_unknown_profile_before_provider_call(tmp_path):
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return httpx.Response(500)

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    response = client.post(
        "/api/episodes/1/summary-preview",
        json={"summary_mode": "daily_digest", "summary_profile": "unknown"},
    )

    assert response.status_code == 422
    assert calls == []
