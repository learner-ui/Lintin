import sqlite3
from pathlib import Path

from tests.api.support import seeded_client


def test_read_requires_knowledge_and_never_changes_playback(tmp_path: Path):
    client = seeded_client(tmp_path)
    assert client.put("/api/episodes/1/state", json={"is_read": True}).status_code == 409
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("""INSERT INTO ai_runs(id, task, episode_id, input_sha256,
            provider_name, base_url, api_mode, model, reasoning_effort, prompt_version,
            status, started_at, output_json) VALUES ('read-test','knowledge',1,'test',
            'fixture','http://localhost','chat_completions','fixture','none','test',
            'SUCCEEDED','2026-09-12','{}')""")
    before = client.put(
        "/api/episodes/1/state",
        json={
            "completed": True,
            "queued": True,
            "starred": True,
            "play_position_seconds": 82,
        },
    ).json()
    assert before["is_read"] == 0
    assert client.get("/api/episodes/1").json()["state"]["is_read"] == 0  # GET is not a visit.
    assert client.get("/api/episodes?state=read").json() == []
    for _ in range(2):
        response = client.put("/api/episodes/1/state", json={"is_read": True})
        assert response.status_code == 200
        assert response.json()["is_read"] == 1
    listing = client.get("/api/episodes?state=read").json()
    assert listing[0]["workspace_ready"] == 1
    assert listing[0]["is_read"] == 1
    after = client.put("/api/episodes/1/state", json={"is_read": False}).json()
    for field in ["completed", "queued", "starred", "play_position_seconds", "queue_position"]:
        assert after[field] == before[field]
    assert client.get("/api/episodes?state=read").json() == []
    assert client.get("/api/episodes?state=completed").json()[0]["id"] == 1
