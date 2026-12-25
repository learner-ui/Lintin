from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import httpx

from podcast_news_lab.ai_provider import MemorySecretStore
from tests.api.support import seeded_client


def test_ai_settings_never_return_api_key_and_models_are_discoverable(
    tmp_path: Path,
) -> None:
    seen_authorization: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_authorization.append(request.headers.get("authorization", ""))
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "model-z"}, {"id": "model-a"}]})
        raise AssertionError(request.url)

    secrets = MemorySecretStore()
    client = seeded_client(
        tmp_path,
        secret_store=secrets,
        ai_transport=httpx.MockTransport(handler),
    )
    saved = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "本地兼容服务",
            "base_url": "http://127.0.0.1:9999/v1/chat/completions",
            "api_mode": "auto",
            "model": "model-a",
            "reasoning_effort": "high",
            "enabled": True,
            "api_key": "secret-value",
        },
    )

    assert saved.status_code == 200
    assert saved.json()["base_url"] == "http://127.0.0.1:9999/v1"
    assert saved.json()["has_api_key"] is True
    assert "secret-value" not in saved.text
    assert client.post("/api/ai/models").json()["models"] == ["model-a", "model-z"]
    assert seen_authorization == ["Bearer secret-value"]


def test_cpa_profile_can_save_key_and_load_models_before_selecting_one(
    tmp_path: Path,
) -> None:
    provider_requests: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        provider_requests.append((request.url.path, request.headers.get("authorization", "")))
        assert request.url.path == "/v1/models"
        return httpx.Response(
            200,
            json={"data": [{"id": "cpa-model-b"}, {"id": "cpa-model-a"}]},
        )

    secret_value = "ordinary-cpa-test-key"
    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore(),
        ai_transport=httpx.MockTransport(handler),
    )
    created = client.post(
        "/api/ai/providers",
        json={
            "provider_name": "CPA / CLIProxyAPI",
            "base_url": "http://127.0.0.1:8317/v1",
            "api_mode": "chat_completions",
            "model": "",
            "reasoning_effort": "default",
            "enabled": False,
            "api_key": secret_value,
            "is_active": False,
        },
    )

    assert created.status_code == 200
    profile = created.json()
    assert profile["model"] == ""
    assert profile["enabled"] is False
    assert profile["is_active"] is False
    assert profile["has_api_key"] is True
    assert secret_value not in created.text

    models = client.post(f"/api/ai/models?provider_id={profile['id']}")
    assert models.status_code == 200
    assert models.json()["models"] == ["cpa-model-a", "cpa-model-b"]
    assert provider_requests == [("/v1/models", f"Bearer {secret_value}")]

    test_without_model = client.post(f"/api/ai/test?provider_id={profile['id']}")
    assert test_without_model.status_code == 409
    assert test_without_model.json()["detail"] == "Choose an AI provider model first"
    assert provider_requests == [("/v1/models", f"Bearer {secret_value}")]

    enable_without_model = client.put(
        f"/api/ai/providers/{profile['id']}",
        json={
            "provider_name": "CPA / CLIProxyAPI",
            "base_url": "http://127.0.0.1:8317/v1",
            "api_mode": "chat_completions",
            "model": "",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert enable_without_model.status_code == 409
    assert enable_without_model.json()["detail"] == ("Choose a model before enabling the provider")

    activate_disabled = client.post(f"/api/ai/providers/{profile['id']}/activate")
    assert activate_disabled.status_code == 409
    assert activate_disabled.json()["detail"] == (
        "Enable the provider before setting it as current"
    )

    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.row_factory = sqlite3.Row
        connection.execute(
            "UPDATE ai_providers SET enabled=1 WHERE id=?",
            (profile["id"],),
        )
        stored_profile = dict(
            connection.execute(
                "SELECT * FROM ai_providers WHERE id=?",
                (profile["id"],),
            ).fetchone()
        )
    assert secret_value not in json.dumps(stored_profile)

    activate_without_model = client.post(f"/api/ai/providers/{profile['id']}/activate")
    assert activate_without_model.status_code == 409
    assert activate_without_model.json()["detail"] == (
        "Choose a model before setting this provider as current"
    )

    selected = client.put(
        f"/api/ai/providers/{profile['id']}",
        json={
            "provider_name": "CPA / CLIProxyAPI",
            "base_url": "http://127.0.0.1:8317/v1",
            "api_mode": "chat_completions",
            "model": "cpa-model-b",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert selected.status_code == 200
    assert selected.json()["model"] == "cpa-model-b"
    assert selected.json()["enabled"] is True

    activated = client.post(f"/api/ai/providers/{profile['id']}/activate")
    assert activated.status_code == 200
    assert activated.json()["is_active"] is True
    assert client.get("/api/ai/settings").json()["model"] == "cpa-model-b"


def test_multiple_ai_provider_profiles_keep_keys_separate_and_can_switch(
    tmp_path: Path,
) -> None:
    seen_authorization: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_authorization.append(request.headers.get("authorization", ""))
        return httpx.Response(200, json={"data": [{"id": "model-a"}]})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore(),
        ai_transport=httpx.MockTransport(handler),
    )
    first = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "DeepSeek 服务",
            "base_url": "https://deepseek.example/v1",
            "api_mode": "auto",
            "model": "deepseek-v4-flash",
            "reasoning_effort": "default",
            "enabled": True,
            "api_key": "key-one",
        },
    ).json()
    second_response = client.post(
        "/api/ai/providers",
        json={
            "provider_name": "Grok 服务",
            "base_url": "https://grok.example/v1",
            "api_mode": "auto",
            "model": "grok4.5",
            "reasoning_effort": "default",
            "enabled": True,
            "api_key": "key-two",
            "is_active": False,
        },
    )

    assert second_response.status_code == 200
    second = second_response.json()
    providers = client.get("/api/ai/providers").json()
    assert [item["model"] for item in providers] == ["deepseek-v4-flash", "grok4.5"]
    assert all(item["has_api_key"] for item in providers)
    assert "key-one" not in json.dumps(providers)
    assert "key-two" not in json.dumps(providers)

    assert client.post(f"/api/ai/models?provider_id={first['id']}").status_code == 200
    assert client.post(f"/api/ai/models?provider_id={second['id']}").status_code == 200
    assert seen_authorization == ["Bearer key-one", "Bearer key-two"]

    activated = client.post(f"/api/ai/providers/{second['id']}/activate")
    assert activated.status_code == 200
    assert activated.json()["is_active"] is True
    assert client.get("/api/ai/settings").json()["model"] == "grok4.5"


def test_draft_models_do_not_save_profile_or_key(tmp_path: Path) -> None:
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, request.headers.get("authorization")))
        return httpx.Response(200, json={"data": [{"id": "draft-model"}]})

    secrets = MemorySecretStore()
    client = seeded_client(
        tmp_path, secret_store=secrets, ai_transport=httpx.MockTransport(handler)
    )
    before = client.get("/api/ai/providers").json()
    result = client.post(
        "/api/ai/models/preview",
        json={
            "base_url": "http://172.20.10.2:8319/v1",
            "api_key": "draft-only",
        },
    )
    assert result.status_code == 200
    assert result.json() == {"models": ["draft-model"]}
    assert client.get("/api/ai/providers").json() == before
    assert seen == [("/v1/models", "Bearer draft-only")]
    assert "draft-only" not in result.text


def test_delete_provider_and_prevent_key_reuse_at_changed_url(tmp_path: Path) -> None:
    client = seeded_client(tmp_path, secret_store=MemorySecretStore())
    active = client.get("/api/ai/providers").json()[0]
    created = client.post(
        "/api/ai/providers",
        json={
            "provider_name": "Disposable",
            "base_url": "https://example.com/v1",
            "api_mode": "auto",
            "model": "test",
            "api_key": "secret",
            "enabled": False,
        },
    ).json()
    denied = client.post(
        "/api/ai/models/preview",
        json={
            "provider_id": created["id"],
            "base_url": "https://other.example/v1",
        },
    )
    assert denied.status_code == 400
    assert client.delete(f"/api/ai/providers/{active['id']}").status_code == 409
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "INSERT INTO ai_runs(id,task,input_sha256,provider_name,base_url,api_mode,model,"
            "reasoning_effort,prompt_version,status,started_at,provider_id) "
            "VALUES ('delete-audit','connection_test','hash','Disposable','https://example.com',"
            "'auto','test','default','test','RUNNING','2026-09-19',?)",
            (created["id"],),
        )
    assert client.delete(f"/api/ai/providers/{created['id']}").status_code == 409
    assert next(p for p in client.get("/api/ai/providers").json() if p["id"] == created["id"])[
        "has_api_key"
    ]
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE ai_runs SET status='SUCCEEDED' WHERE id='delete-audit'")
    assert client.delete(f"/api/ai/providers/{created['id']}").json() == {"deleted": True}
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert connection.execute(
            "SELECT provider_id,provider_name FROM ai_runs WHERE id='delete-audit'"
        ).fetchone() == (None, "Disposable")
    assert all(p["id"] != created["id"] for p in client.get("/api/ai/providers").json())
    assert client.delete(f"/api/ai/providers/{created['id']}").status_code == 404


def test_model_test_uses_a_real_short_question(tmp_path: Path) -> None:
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        requests.append(body)
        assert request.url.path == "/v1/chat/completions"
        assert body["messages"][-1]["content"] == "播客是什么？"
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "播客是一种可按需收听的音频节目。"}}],
                "usage": {"total_tokens": 12},
            },
        )

    client = seeded_client(
        tmp_path, secret_store=MemorySecretStore(), ai_transport=httpx.MockTransport(handler)
    )
    profile = client.post(
        "/api/ai/providers",
        json={
            "provider_name": "Test question",
            "base_url": "https://example.com/v1",
            "api_mode": "chat_completions",
            "model": "test",
            "api_key": "test-key",
        },
    ).json()
    result = client.post(f"/api/ai/test?provider_id={profile['id']}")
    assert result.status_code == 200
    assert result.json()["status"] == "SUCCEEDED"
    assert "音频节目" in result.json()["message"]
    assert len(requests) == 1
