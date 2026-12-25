from pathlib import Path

from tests.api.support import seeded_client


def test_share_is_opt_in_revocable_and_redacted(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    item = client.post("/api/lists", json={"name": "Share test", "kind": "episodes"}).json()
    endpoint = f"/api/lists/{item['id']}/share"
    assert client.get(endpoint).json() == {"enabled": False, "path": None}
    assert client.get("/api/shared/lists/missing").status_code == 404
    assert client.put(endpoint, json={"enabled": "false"}).status_code == 422
    client.put(f"/api/lists/{item['id']}/episodes/1")
    enabled = client.put(endpoint, json={"enabled": True}).json()
    assert enabled["enabled"] is True
    token = enabled["path"].split("/")[-1]
    assert len(token) >= 32
    assert client.put(endpoint, json={"enabled": True}).json() == enabled
    public = client.get(f"/api/shared/lists/{token}")
    assert public.headers["cache-control"] == "no-store"
    assert public.json()["episodes"][0]["title"] == "测试节目"
    assert "starred" not in public.json()["episodes"][0]
    assert "play_position_seconds" not in public.json()["episodes"][0]
    assert client.put(endpoint, json={"enabled": False}).json()["path"] is None
    assert client.get(f"/api/shared/lists/{token}").status_code == 404
    second = client.put(endpoint, json={"enabled": True}).json()["path"].split("/")[-1]
    assert second != token
    client.delete(f"/api/lists/{item['id']}")
    assert client.get(f"/api/shared/lists/{second}").status_code == 404
    assert client.get(endpoint).status_code == 404
    assert client.put(endpoint, json={"enabled": True}).status_code == 404
