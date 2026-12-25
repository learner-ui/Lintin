import logging
from uuid import uuid4

from fastapi.testclient import TestClient

from tests.api.test_user_isolation import hosted_users


def event():
    return {
        "attempt_id": str(uuid4()),
        "phase": "play_requested",
        "elapsed_ms": 100,
        "visibility": "hidden",
        "ready_state": 0,
        "network_state": 2,
        "paused": False,
        "position_seconds": 0,
        "play_result": "pending",
        "error_name": "none",
        "context_state": "none",
        "session_type": "playback",
        "session_state": "inactive",
        "source_kind": "direct",
        "browser": "safari",
        "ios_major": 27,
    }


def test_diagnostics_require_account_and_never_modify_playback_data(tmp_path, caplog):
    member, _, database = hosted_users(tmp_path)
    guest = TestClient(member.app)
    payload = event()
    assert guest.post("/api/playback/diagnostics", json=payload).status_code == 401
    with database.connect() as c:
        before = [tuple(r) for r in c.execute("SELECT * FROM user_episode_state")]
    with caplog.at_level(logging.WARNING):
        assert member.post("/api/playback/diagnostics", json=payload).status_code == 204
    assert payload["attempt_id"] in caplog.text and '"actor":2' in caplog.text
    with database.connect() as c:
        assert before == [tuple(r) for r in c.execute("SELECT * FROM user_episode_state")]
    for extra in (
        {"title": "private content"},
        {"source_url": "https://private.example"},
        {"error_name": "arbitrary text"},
        {"ready_state": 100},
        {"position_seconds": -1},
    ):
        assert (
            member.post("/api/playback/diagnostics", json={**payload, **extra}).status_code == 422
        )


def test_diagnostic_log_volume_is_bounded_per_account(tmp_path, caplog):
    member, _, _ = hosted_users(tmp_path)
    with caplog.at_level(logging.WARNING):
        for _ in range(82):
            assert member.post("/api/playback/diagnostics", json=event()).status_code == 204
    assert sum("playback_transition" in r.message for r in caplog.records) == 80
