import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from podcast_news_lab.accounts.actor import Actor, acting_as
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.state_store import EpisodeStateStore
from tests.api.support import seeded_client
from tests.api.test_user_isolation import hosted_users


def seed(tmp_path: Path):
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        for eid in (2, 3):
            db.execute(
                """INSERT INTO episodes(id, podcast_id, episode_key, title,
                       enclosure_url, rss_item_hash, published_at, created_at, updated_at)
                       VALUES (?, 1, ?, 'Catalog', 'https://example.com/a.mp3', ?,
                               'now', 'now', 'now')""",
                (eid, f"ep{eid}", f"hash{eid}"),
            )
    return client


def test_resume_checkpoint_conflict_and_unrelated_mutations(tmp_path):
    client = seed(tmp_path)
    initial = client.post("/api/episodes/1/playback/start", json={"request_id": "first"}).json()
    body = {
        "play_position_seconds": 480,
        "expected_playback_revision": initial["playback_revision"],
        "playback_write_id": "checkpoint",
    }
    saved = client.put("/api/episodes/1/state", json=body).json()
    assert client.put("/api/episodes/1/state", json=body).json() == saved
    assert (
        client.put(
            "/api/episodes/1/state",
            json={**body, "play_position_seconds": 0, "playback_write_id": "stale"},
        ).status_code
        == 409
    )
    client.put("/api/episodes/1/state", json={"starred": True})
    resumed = client.post(
        "/api/episodes/1/playback/start", json={"request_id": "other-browser"}
    ).json()
    assert resumed["play_position_seconds"] == 480
    assert resumed["starred"] == 1
    assert resumed["playback_revision"] == saved["playback_revision"] + 1
    assert (
        client.put(
            "/api/episodes/1/state",
            json={
                **body,
                "expected_playback_revision": saved["playback_revision"],
                "playback_write_id": "old-browser",
            },
        ).status_code
        == 409
    )
    assert client.get("/api/episodes/1/state").json()["account_scope"] == "local"


def test_play_next_catalog_queue_and_idempotent_advance(tmp_path):
    client = seed(tmp_path)
    current = client.post("/api/episodes/1/playback/start", json={"request_id": "first"}).json()
    client.put("/api/episodes/3/state", json={"queued": True, "queue_action": "end"})
    client.put(
        "/api/episodes/2/state",
        json={
            "queued": True,
            "queue_action": "next",
            "queue_after_episode_id": 1,
            "play_position_seconds": 120,
        },
    )
    assert [e["id"] for e in client.get("/api/episodes?state=queued").json()] == [1, 2, 3]
    body = {
        "request_id": "ended",
        "expected_playback_revision": current["playback_revision"],
        "position_seconds": 640.285,
    }
    response = client.post("/api/episodes/1/playback/advance", json=body)
    assert response.status_code == 200
    next_state = response.json()["next_state"]
    assert (next_state["episode_id"], next_state["play_position_seconds"]) == (2, 120)
    assert client.post("/api/episodes/1/playback/advance", json=body).json() == response.json()
    assert [e["id"] for e in client.get("/api/episodes?state=queued").json()] == [2, 3]
    finished = client.get("/api/episodes/1/state").json()
    assert finished["playback_finished"] == 1 and finished["completed"] == 0
    restarted = client.post("/api/episodes/1/playback/start", json={"request_id": "replay"}).json()
    assert restarted["play_position_seconds"] == 0
    assert client.post("/api/episodes/1/playback/advance", json=body).status_code == 409


def test_old_browser_cannot_advance_new_selection(tmp_path):
    client = seed(tmp_path)
    current = client.post("/api/episodes/1/playback/start", json={"request_id": "first"}).json()
    client.post("/api/episodes/2/playback/start", json={"request_id": "second"})
    response = client.post(
        "/api/episodes/1/playback/advance",
        json={
            "request_id": "old-ended",
            "expected_playback_revision": current["playback_revision"],
            "position_seconds": 640,
        },
    )
    assert response.status_code == 409
    assert client.get("/api/episodes/1/state").json()["queued"] == 1


def test_concurrent_star_and_progress_preserve_both(tmp_path):
    seed(tmp_path)
    store = EpisodeStateStore(Database(tmp_path / "library.sqlite3"))
    for position in range(1, 11):
        with ThreadPoolExecutor(2) as pool:
            futures = [
                pool.submit(store.update, 1, starred=bool(position % 2)),
                pool.submit(store.update, 1, play_position_seconds=position),
            ]
            for future in futures:
                future.result()
        state = store.get(1)
        assert state["play_position_seconds"] == position
        assert state["starred"] == position % 2


def test_progress_is_owned_and_private_queue_is_excluded(tmp_path):
    seed(tmp_path)
    database = Database(tmp_path / "library.sqlite3")
    with database.connect() as db:
        db.execute("""INSERT INTO users(id,email,role,status,created_at)
                    VALUES(2,'second@example.test','member','active','second')""")
        db.execute("INSERT INTO episode_private_access VALUES(2, 2, 'now')")
    store = EpisodeStateStore(database)
    store.start(1, request_id="owner")
    store.update(1, play_position_seconds=333)
    store.update(2, queued=True, queue_action="end")
    state = store.get(1)
    assert (
        store.advance(
            1,
            request_id="done",
            expected_playback_revision=state["playback_revision"],
            position_seconds=400,
        )["next_state"]
        is None
    )
    with acting_as(Actor(2, hosted=True)):
        assert store.get(1)["play_position_seconds"] == 0
        assert store.start(1, request_id="second")["play_position_seconds"] == 0


def test_finite_position_validation(tmp_path):
    client = seed(tmp_path)
    for body in ({"start_seconds": -1}, {"start_seconds": "Infinity"}):
        assert (
            client.post(
                "/api/episodes/1/playback/start", json={"request_id": "invalid", **body}
            ).status_code
            == 422
        )


def test_playback_scope_guards_cookie_switch_and_private_reads(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    scope = alice.get("/api/episodes/1/state").json()["account_scope"]
    alice.post("/api/episodes/1/playback/start", json={"request_id": "alice"})
    alice.put("/api/episodes/1/state", json={"play_position_seconds": 55})
    alice.delete("/api/episodes/1/library")
    alice.put("/api/episodes/1/state", json={"play_position_seconds": 56})
    assert alice.get("/api/episodes/1/state").json()["in_library"] == 0
    assert bob.get("/api/episodes/1/state").json()["play_position_seconds"] == 0
    assert (
        bob.post(
            "/api/episodes/1/playback/start",
            json={
                "request_id": "wrong-account",
                "expected_account_scope": scope,
            },
        ).status_code
        == 409
    )
    assert (
        bob.put(
            "/api/episodes/1/state",
            json={
                "play_position_seconds": 55,
                "expected_account_scope": scope,
            },
        ).status_code
        == 409
    )
    with database.connect() as connection:
        connection.execute("INSERT INTO episode_private_access VALUES (2, 1, 'now')")
    assert alice.get("/api/episodes/1/state").status_code == 200
    assert bob.get("/api/episodes/1/state").status_code == 404
