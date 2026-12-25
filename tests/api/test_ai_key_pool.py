"""Several API keys per AI provider spread concurrent requests (user request 2026-10-29)."""

import httpx
from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.api.app import create_app


class ModelEndpoint:
    """Answers chat completions and records which key each request used."""

    def __init__(self) -> None:
        self.keys: list[str] = []
        self.rate_limited: set[str] = set()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        key = request.headers["authorization"].removeprefix("Bearer ")
        self.keys.append(key)
        if key in self.rate_limited:
            self.rate_limited.discard(key)
            limited = {"error": {"type": "rate_limit_error"}}
            return httpx.Response(429, json=limited, request=request)
        return httpx.Response(
            200, json={"choices": [{"message": {"content": "播客是音频节目。"}}]}, request=request
        )


def _client(tmp_path, endpoint: ModelEndpoint, secrets: MemorySecretStore) -> TestClient:
    app = create_app(
        tmp_path / "keys.sqlite3",
        tmp_path / "data",
        secret_store=secrets,
        ai_transport=httpx.MockTransport(endpoint),
    )
    return TestClient(app)


def test_requests_rotate_across_keys_and_a_rate_limited_key_hands_over(tmp_path):
    endpoint = ModelEndpoint()
    secrets = MemorySecretStore()
    with _client(tmp_path, endpoint, secrets) as client:
        provider_id = client.get("/api/ai/providers").json()[0]["id"]
        saved = client.put(
            f"/api/ai/providers/{provider_id}",
            json={
                "provider_name": "百炼", "base_url": "https://llm.example/v1",
                "api_mode": "chat_completions", "model": "m", "reasoning_effort": "default",
                "enabled": True, "api_key": "key-a",
            },
        )
        assert saved.status_code == 200, saved.text
        keys = client.post(
            f"/api/ai/providers/{provider_id}/keys", json={"label": "第二个", "api_key": "key-b"}
        )
        assert keys.status_code == 200, keys.text
        assert "key-b" not in keys.text, "keys are never returned"
        assert [(k["label"], k["enabled"], k["has_api_key"]) for k in keys.json()] == [
            ("第二个", True, True)
        ]
        assert client.get("/api/ai/providers").json()[0]["key_count"] == 2

        for _ in range(3):
            assert client.post(f"/api/ai/test?provider_id={provider_id}").status_code == 200
        assert endpoint.keys == ["key-a", "key-b", "key-a"], "round-robin across both keys"

        # The next turn is key-b; a 429 there moves the same request to key-a.
        endpoint.keys.clear()
        endpoint.rate_limited.add("key-b")
        assert client.post(f"/api/ai/test?provider_id={provider_id}").status_code == 200
        assert endpoint.keys == ["key-b", "key-a"]
        # key-b now rests, so its next turn goes to key-a too.
        endpoint.keys.clear()
        assert client.post(f"/api/ai/test?provider_id={provider_id}").status_code == 200
        assert endpoint.keys == ["key-a"]

        key_id = keys.json()[0]["id"]
        key_url = f"/api/ai/providers/{provider_id}/keys/{key_id}"
        disabled = client.put(key_url, json={"enabled": False})
        assert disabled.json()[0]["enabled"] is False
        assert client.get("/api/ai/providers").json()[0]["key_count"] == 1
        endpoint.keys.clear()
        endpoint.rate_limited.add("key-a")
        failed = client.post(f"/api/ai/test?provider_id={provider_id}")
        assert failed.status_code == 502 and endpoint.keys == ["key-a"], "one key: no other to try"

        accounts_before = set(secrets.values)
        assert client.delete(f"/api/ai/providers/{provider_id}/keys/{key_id}").json() == []
        assert len(accounts_before - set(secrets.values)) == 1, "the deleted key's secret is gone"
        assert client.delete(f"/api/ai/providers/{provider_id}/keys/{key_id}").status_code == 404
