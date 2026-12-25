from __future__ import annotations

import sqlite3
from pathlib import Path

from tests.api.support import seeded_client


def test_same_names_across_kinds_keep_memberships_rename_and_delete_isolated(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    lists = {}
    for kind in ("podcasts", "clips", "episodes"):
        response = client.post("/api/lists", json={"name": "同名", "kind": kind})
        assert response.status_code == 200
        lists[kind] = response.json()
        assert client.post("/api/lists", json={"name": "同名", "kind": kind}).status_code == 409
    assert len({item["id"] for item in lists.values()}) == 3
    episode_id, podcast_id, clip_id = (
        lists[kind]["id"] for kind in ("episodes", "podcasts", "clips")
    )
    assert client.put("/api/episodes/1/state", json={"list_name": "同名"}).status_code == 200
    assert client.put(f"/api/lists/{podcast_id}/podcasts/1").status_code == 200
    for endpoint in ("/api/lists", f"/api/lists/{podcast_id}", f"/api/lists/{clip_id}"):
        result = client.get(endpoint).json()
        items = result if isinstance(result, list) else [result]
        for item in items:
            if item["id"] in (podcast_id, clip_id):
                assert item["episode_count"] == 0
                assert item["episodes"] == []
    assert client.delete(f"/api/lists/{podcast_id}/episodes/1").status_code == 409
    assert client.put(f"/api/lists/{podcast_id}", json={"name": "改名"}).status_code == 200
    assert client.get(f"/api/lists/{episode_id}").json()["episodes"][0]["id"] == 1
    assert client.put(f"/api/lists/{podcast_id}", json={"name": "同名"}).status_code == 200
    assert client.delete(f"/api/lists/{podcast_id}").status_code == 200
    assert client.get(f"/api/lists/{episode_id}").json()["episode_count"] == 1
    assert client.get(f"/api/lists/{clip_id}").json()["name"] == "同名"
    assert client.put(f"/api/lists/{episode_id}", json={"name": "节目改名"}).status_code == 200
    assert client.get(f"/api/lists/{episode_id}").json()["episode_count"] == 1
    assert client.get(f"/api/lists/{clip_id}").json()["name"] == "同名"


def test_list_name_migration_preserves_ids_children_and_share_grants(tmp_path: Path) -> None:
    from podcast_news_lab.db import Database

    client = seeded_client(tmp_path)
    legacy = client.post("/api/lists", json={"name": "旧混合列表", "icon": "book"}).json()
    identity = legacy["id"]
    assert client.put(f"/api/lists/{identity}/episodes/1").status_code == 200
    assert client.put(f"/api/lists/{identity}/podcasts/1").status_code == 200
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "INSERT INTO list_shares VALUES (?, 'fixture-token', '2026-09-30')", (identity,)
        )
        connection.execute("DROP INDEX idx_user_lists_kind_name")
        connection.execute("CREATE UNIQUE INDEX fixture_old_list_names ON user_lists(name)")
        connection.execute(
            "DELETE FROM schema_migrations WHERE version='046_list_names_by_kind.sql'"
        )
    db = Database(tmp_path / "library.sqlite3")
    assert db.migrate() == ["046_list_names_by_kind.sql"]
    assert db.migrate() == []
    # A real upgrade runs 049 after 046; replay its user_lists ownership step here.
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.executescript(
            """
            ALTER TABLE user_lists ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
            DROP INDEX idx_user_lists_kind_name;
            CREATE UNIQUE INDEX idx_user_lists_kind_name
                ON user_lists(user_id, COALESCE(kind, 'episodes'), name);
            """
        )
    restored = client.get(f"/api/lists/{identity}").json()
    assert restored["id"] == identity and restored["icon"] == "book"
    assert restored["kind"] is None
    assert restored["episode_count"] == 1 and restored["podcast_count"] == 1
    with db.connect() as connection:
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert (
            connection.execute(
                "SELECT token FROM list_shares WHERE list_id=?", (identity,)
            ).fetchone()[0]
            == "fixture-token"
        )
    assert (
        client.post("/api/lists", json={"name": legacy["name"], "kind": "episodes"}).status_code
        == 409
    )
    assert (
        client.post("/api/lists", json={"name": legacy["name"], "kind": "podcasts"}).status_code
        == 200
    )


def test_typed_memberships_reject_cross_kind_without_changing_existing_state(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE podcasts SET image_url='https://example.com/podcast.png'")
        connection.execute("UPDATE episodes SET image_url='https://example.com/episode.png'")
        connection.execute("""INSERT INTO clips
            (id, episode_id, start_seconds, end_seconds, title, path, status, created_at)
            VALUES ('typed-clip', 1, 12.5, 20, '片段', 'unused.m4a', 'SUCCEEDED', '2026-09-25')""")
    lists = {
        kind: client.post("/api/lists", json={"name": kind, "kind": kind}).json()
        for kind in ("episodes", "podcasts", "clips")
    }
    resources = {"episodes": "1", "podcasts": "1", "clips": "typed-clip"}
    for kind, resource in resources.items():
        target = lists[kind]
        for _ in range(2):
            assert client.put(f"/api/lists/{target['id']}/{kind}/{resource}").status_code == 200
        count_key = {
            "episodes": "episode_count",
            "podcasts": "podcast_count",
            "clips": "clip_count",
        }[kind]
        assert client.get(f"/api/lists/{target['id']}").json()[count_key] == 1
        for other, wrong in lists.items():
            if other != kind:
                assert client.put(f"/api/lists/{wrong['id']}/{kind}/{resource}").status_code == 409
        assert client.get(f"/api/lists/{target['id']}").json()[count_key] == 1
    before = client.get("/api/episodes/1").json()["state"]
    indexed = {item["kind"]: item for item in client.get("/api/lists").json()}
    assert indexed["episodes"]["preview_images"] == ["https://example.com/episode.png"]
    assert indexed["clips"]["preview_images"] == ["https://example.com/episode.png"]
    assert indexed["podcasts"]["preview_images"] == ["https://example.com/podcast.png"]
    response = client.put("/api/episodes/1/state", json={"list_name": "clips", "starred": True})
    assert response.status_code == 409
    assert client.get("/api/episodes/1").json()["state"] == before
    legacy = client.post("/api/lists", json={"name": "legacy mixed"}).json()
    for kind, resource in resources.items():
        assert client.put(f"/api/lists/{legacy['id']}/{kind}/{resource}").status_code == 200
    mixed = client.get(f"/api/lists/{legacy['id']}").json()
    assert [mixed[key] for key in ("episode_count", "podcast_count", "clip_count")] == [1, 1, 1]
    assert [clip["id"] for clip in mixed["clips"]] == ["typed-clip"]
    legacy_index = next(
        item for item in client.get("/api/lists").json() if item["id"] == legacy["id"]
    )
    assert legacy_index["preview_images_by_kind"] == {
        "episodes": ["https://example.com/episode.png"],
        "podcasts": ["https://example.com/podcast.png"],
        "clips": ["https://example.com/episode.png"],
    }
    assert mixed["clips"][0]["episode_title"] == "测试节目"
    assert client.get(f"/api/lists/{lists['clips']['id']}").json()["clips"] == []


def test_list_kind_and_icon_persist_and_edit_preserves_memberships(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    for kind in ("episodes", "podcasts", "clips"):
        response = client.post("/api/lists", json={"name": kind, "kind": kind, "icon": "coffee"})
        assert response.status_code == 200
        item = response.json()
        assert item["kind"] == kind
        assert item["icon"] == "coffee"
        edited = client.put(
            f"/api/lists/{item['id']}", json={"name": f"New {kind}", "icon": "brain"}
        )
        assert edited.status_code == 200
        assert edited.json()["kind"] == kind
        assert edited.json()["icon"] == "brain"
        # Older edit callers omit icon; this must not reset the user's selection.
        client.put(f"/api/lists/{item['id']}", json={"name": kind})
        assert client.get(f"/api/lists/{item['id']}").json()["icon"] == "brain"
    legacy = client.post("/api/lists", json={"name": "legacy"}).json()
    assert legacy["kind"] is None
    client.put(f"/api/lists/{legacy['id']}/episodes/1")
    client.put(f"/api/lists/{legacy['id']}", json={"name": "renamed", "icon": "book"})
    assert client.get(f"/api/lists/{legacy['id']}").json()["episodes"][0]["id"] == 1
    conflict = client.put(f"/api/lists/{legacy['id']}", json={"name": "episodes", "icon": "star"})
    assert conflict.status_code == 409
    preserved = client.get(f"/api/lists/{legacy['id']}").json()
    assert preserved["name"] == "renamed" and preserved["icon"] == "book"
    assert preserved["episode_count"] == 1
    assert client.post("/api/lists", json={"name": "bad", "kind": "unknown"}).status_code == 422
    assert client.post("/api/lists", json={"name": "bad", "icon": "<svg>"}).status_code == 422


def test_named_lists_are_persistent_and_filterable(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    created = client.post("/api/lists", json={"name": "通勤清单", "description": "本周收听"})
    assert created.status_code == 200
    assert created.json()["episode_count"] == 0

    assigned = client.put("/api/episodes/1/state", json={"list_name": "通勤清单"})
    assert assigned.status_code == 200
    assert client.get("/api/episodes", params={"list_name": "通勤清单"}).json()[0]["id"] == 1

    listed = client.get("/api/lists").json()
    assert listed[0]["name"] == "通勤清单"
    assert listed[0]["episode_count"] == 1
    assert listed[0]["episodes"][0]["title"] == "测试节目"

    detail = client.get(f"/api/lists/{listed[0]['id']}")
    assert detail.status_code == 200
    assert detail.json()["episodes"][0]["transcript_status"] == "succeeded"

    renamed = client.put(
        f"/api/lists/{listed[0]['id']}",
        json={"name": " 深度 通勤 ", "description": "精听内容"},
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "深度 通勤"
    assert renamed.json()["description"] == "精听内容"
    assert client.get("/api/episodes/1").json()["state"]["list_name"] == "深度 通勤"

    removed_episode = client.delete(f"/api/lists/{listed[0]['id']}/episodes/1")
    assert removed_episode.status_code == 200
    assert removed_episode.json()["episode_count"] == 0

    added_episode = client.put(f"/api/lists/{listed[0]['id']}/episodes/1")
    assert added_episode.status_code == 200
    assert added_episode.json()["episode_count"] == 1
    assert added_episode.json()["episodes"][0]["title"] == "测试节目"

    removed = client.delete(f"/api/lists/{listed[0]['id']}")
    assert removed.status_code == 200
    assert client.get("/api/lists").json() == []


def test_list_resource_endpoints_report_missing_resources(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    created = client.post("/api/lists", json={"name": "稍后收听"}).json()

    assert client.get("/api/lists/999").status_code == 404
    assert client.put("/api/lists/999/episodes/1").status_code == 404
    assert client.put(f"/api/lists/{created['id']}/episodes/999").status_code == 404
    assert client.delete(f"/api/lists/{created['id']}/episodes/999").status_code == 404


def test_list_projection_uses_real_ready_state_and_membership_scope(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    item = client.post("/api/lists", json={"name": "Mixed"}).json()
    endpoint = f"/api/lists/{item['id']}"
    client.put(f"{endpoint}/episodes/1")
    client.put(f"{endpoint}/podcasts/1")
    assert client.get(endpoint).json()["episodes"][0]["workspace_ready"] is False
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE user_episode_state SET is_read=1, play_position_seconds=30")
        connection.execute("""INSERT INTO ai_runs
            (id, task, episode_id, input_sha256, provider_name, base_url, api_mode,
             model, reasoning_effort, prompt_version, status, started_at)
            VALUES ('fixture-knowledge', 'knowledge', 1, 'fixture', 'fixture',
                    'https://fixture.invalid', 'chat', 'fixture', 'none', 'v1',
                    'SUCCEEDED', '2026-09-26')""")
    detail = client.get(endpoint).json()
    assert detail["episodes"][0]["workspace_ready"] is True
    assert detail["episodes"][0]["is_read"] == 1
    assert detail["episodes"][0]["play_position_seconds"] == 30
    assert detail["podcasts"][0]["list_id"] == item["id"]
    assert detail["podcasts"][0]["list_name"] == "Mixed"
    (tmp_path / "data/transcripts/1.corrected.md").unlink()
    assert client.get(endpoint).json()["episodes"][0]["workspace_ready"] is False
    assert client.delete(f"{endpoint}/episodes/1").json()["episodes"] == []
    assert client.get("/api/episodes/1").status_code == 200
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert (
            connection.execute(
                "SELECT is_read FROM user_episode_state WHERE episode_id=1"
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM corpus_episode_memberships WHERE episode_id=1"
            ).fetchone()[0]
            >= 1
        )
