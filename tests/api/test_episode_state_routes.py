from __future__ import annotations

import sqlite3
from pathlib import Path

from tests.api.support import record_user_processing, seeded_client


def test_state_and_highlight_round_trip(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    state = client.put(
        "/api/episodes/1/state",
        json={"starred": True, "play_position_seconds": 18.25},
    )
    assert state.status_code == 200
    assert state.json()["starred"] == 1
    assert state.json()["play_position_seconds"] == 18.25
    assert state.json()["last_played_at"] is None
    assert client.get("/api/episodes", params={"state": "inbox"}).json()[0]["id"] == 1

    played = client.put(
        "/api/episodes/1/state",
        json={"played": True, "play_position_seconds": 19.0},
    )
    assert played.status_code == 200
    assert played.json()["last_played_at"] is not None
    assert client.get("/api/episodes", params={"state": "history"}).json()[0]["id"] == 1

    listed = client.put("/api/episodes/1/state", json={"list_name": "稍后再听"})
    assert listed.json()["list_name"] == "稍后再听"
    cleared = client.put("/api/episodes/1/state", json={"list_name": None})
    assert cleared.json()["list_name"] is None

    highlight = client.post(
        "/api/highlights",
        json={
            "episode_id": 1,
            "start_seconds": 12.5,
            "end_seconds": 20.0,
            "selected_text": "国际足联计划重新讨论世界杯商业权益安排。",
        },
    )
    assert highlight.status_code == 200
    assert client.get("/api/episodes/1").json()["highlights"][0]["id"] == highlight.json()["id"]
    assert client.get("/api/highlights").json()[0]["episode_title"] == "测试节目"


def test_remove_from_library_preserves_episode_and_user_state(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    before = client.put(
        "/api/episodes/1/state",
        json={"starred": True, "completed": True, "queued": True, "play_position_seconds": 18.25},
    ).json()

    removed = client.delete("/api/episodes/1/library")
    assert removed.status_code == 200
    assert removed.json() == {"removed": True}
    assert client.get("/api/episodes", params={"state": "updates"}).json() == []
    assert client.get("/api/episodes", params={"state": "read"}).json() == []
    assert client.get("/api/episodes/1").status_code == 200
    after = client.get("/api/episodes/1").json()["state"]
    for field in ["starred", "completed", "queued", "play_position_seconds", "queue_position"]:
        assert after[field] == before[field]
    assert client.delete("/api/episodes/1/library").json() == {"removed": False}
    assert client.delete("/api/episodes/404/library").status_code == 404


def test_library_episode_partitions_use_independent_user_facts(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO podcasts(id, title, feed_url, resolved_at)
            VALUES (2, '未关注来源', 'https://example.com/unfollowed.xml',
                    '2026-08-10T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO user_podcast_state(user_id,
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES (1, 2, 0, 0, 0, '2026-08-10T00:00:00+00:00')
            """
        )
        connection.executemany(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, enclosure_url,
                rss_item_hash, created_at, updated_at
            ) VALUES (?, 2, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    episode_id,
                    f"partition-{episode_id}",
                    title,
                    f"2026-08-{episode_id + 8:02d}T00:00:00+00:00",
                    f"https://example.com/{episode_id}.mp3",
                    f"partition-hash-{episode_id}",
                    f"2026-08-{episode_id + 8:02d}T00:00:00+00:00",
                    f"2026-08-{episode_id + 8:02d}T00:00:00+00:00",
                )
                for episode_id, title in [
                    (2, "未关注但收藏"),
                    (3, "已读节目"),
                    (4, "旧播放记录"),
                    (5, "主动链接导入"),
                    (6, "目录元数据"),
                    (7, "本地上传"),
                    (8, "用户处理"),
                ]
            ],
        )
        connection.executemany(
            """
            INSERT INTO user_episode_state(user_id,
                episode_id, starred, completed, in_inbox, play_position_seconds,
                last_played_at, updated_at
            ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (2, 1, 0, 1, 0, None, "2026-08-10T00:00:00+00:00"),
                (3, 0, 1, 0, 0, None, "2026-08-11T00:00:00+00:00"),
                (4, 0, 0, 0, 0, "2026-08-12T00:00:00+00:00", "2026-08-12T00:00:00+00:00"),
                (7, 1, 1, 1, 30, "2026-08-20T00:00:00+00:00", "2026-08-20T00:00:00+00:00"),
            ],
        )
        connection.executemany(
            """
            INSERT INTO episode_import_metadata(
                episode_id, source_type, source_url, request_url, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    5,
                    "youtube",
                    "https://youtube.com/watch?v=explicit",
                    "https://youtube.com/watch?v=explicit",
                    "2026-08-18T00:00:00+00:00",
                    "2026-08-18T00:00:00+00:00",
                ),
                (
                    6,
                    "youtube",
                    "https://youtube.com/watch?v=catalog",
                    None,
                    "2026-08-19T00:00:00+00:00",
                    "2026-08-19T00:00:00+00:00",
                ),
                (
                    7,
                    "local_upload",
                    "/tmp/local.m4a",
                    None,
                    "2026-08-20T00:00:00+00:00",
                    "2026-08-20T00:00:00+00:00",
                ),
            ],
        )
        record_user_processing(connection, 7, "2026-08-20T00:00:00+00:00")
        record_user_processing(connection, 8, "2026-08-21T00:00:00+00:00")

    played = client.put(
        "/api/episodes/1/state",
        json={"played": True, "play_position_seconds": 3},
    )
    assert played.status_code == 200

    def ids(state: str) -> list[int]:
        response = client.get("/api/episodes", params={"state": state, "limit": 50})
        assert response.status_code == 200
        return [item["id"] for item in response.json()]

    assert ids("inbox") == [1]
    assert ids("updates") == [1]
    assert ids("starred") == [2]
    assert ids("completed") == [3]
    assert ids("process") == [8]
    assert ids("history") == [1, 4]
    assert ids("imports") == [5]
    assert ids("uploads") == [7]
