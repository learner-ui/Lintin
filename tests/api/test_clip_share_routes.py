"""Sharing grants never reveal content until explicitly enabled."""

import sqlite3
from pathlib import Path

from tests.api.support import seeded_client


def test_clip_share_opt_in_rotation_revocation_and_projection(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    path = tmp_path / "data" / "clips" / "share.m4a"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"share fixture; no playback claim")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "INSERT INTO clips(id,episode_id,start_seconds,end_seconds,"
            "title,path,status,created_at) "
            "VALUES('share-clip',1,12.5,20,'共享片段',?,'SUCCEEDED','2026-09-25')",
            (str(path),),
        )
    endpoint = "/api/clips/share-clip/share"
    assert client.get(endpoint).json() == {"enabled": False, "path": None}
    assert client.put(endpoint, json={"enabled": "false"}).status_code == 422
    assert client.get("/api/shared/clips/missing").status_code == 404
    enabled = client.put(endpoint, json={"enabled": True}).json()
    assert client.put(endpoint, json={"enabled": True}).json() == enabled
    token = enabled["path"].rsplit("/", 1)[-1]
    assert len(token) >= 32
    response = client.get(f"/api/shared/clips/{token}")
    assert response.headers["cache-control"] == "no-store"
    public = response.json()
    assert public["title"] == "共享片段"
    assert public["summary"] is None
    assert public["sentences"]
    assert all(s["start_seconds"] < 20 and s["end_seconds"] > 12.5 for s in public["sentences"])
    for secret in ("path", "list_id", "list_name", "episode_id", "source_layer", "status"):
        assert secret not in public
    assert all("id" not in sentence for sentence in public["sentences"])
    assert client.get(f"/api/shared/lists/{token}").status_code == 404
    assert client.put(endpoint, json={"enabled": False}).json()["path"] is None
    assert client.get(f"/api/shared/clips/{token}").status_code == 404
    second = client.put(endpoint, json={"enabled": True}).json()["path"].rsplit("/", 1)[-1]
    assert token != second
    assert client.delete("/api/clips/share-clip").status_code == 200
    assert client.get(f"/api/shared/clips/{second}").status_code == 404
    assert client.get(endpoint).status_code == 404
    assert client.put(endpoint, json={"enabled": True}).status_code == 404
