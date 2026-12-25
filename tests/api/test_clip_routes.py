from __future__ import annotations

import json
import sqlite3
import subprocess
from pathlib import Path

import pytest

from tests.api.support import seeded_client


def _install_fake_clip_media_tools(
    monkeypatch: pytest.MonkeyPatch,
    *,
    ffmpeg_returncode: int = 0,
) -> list[list[str]]:
    commands: list[list[str]] = []

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[str]:
        commands.append(command)
        tool_name = Path(command[0]).name
        if tool_name == "ffprobe":
            duration = 7.5 if Path(command[-1]).parent.name == "clips" else 240.0
            payload = json.dumps(
                {"format": {"duration": str(duration), "format_name": "mov,mp4,m4a"}}
            )
            return subprocess.CompletedProcess(command, 0, payload, "")
        if tool_name != "ffmpeg":
            return subprocess.CompletedProcess(command, 127, "", "not a mocked media tool")
        output = Path(command[-1])
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_bytes(b"partial" if ffmpeg_returncode else b"decodable-clip")
        return subprocess.CompletedProcess(command, ffmpeg_returncode, "", "encode failed")

    monkeypatch.setattr(subprocess, "run", fake_run)
    return commands


def _add_local_episode_audio(tmp_path: Path) -> Path:
    audio_path = tmp_path / "data" / "audio" / "source.m4a"
    audio_path.parent.mkdir(parents=True, exist_ok=True)
    audio_path.write_bytes(b"decodable-source")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'audio', ?, 'succeeded', '2026-08-09T00:00:00+00:00')
            """,
            (str(audio_path),),
        )
    return audio_path


def test_clip_lists_and_delete_are_persistent(tmp_path: Path, monkeypatch) -> None:
    client = seeded_client(tmp_path)
    audio_path = tmp_path / "data" / "source.m4a"
    audio_path.write_bytes(b"audio")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'audio', ?, 'succeeded', '2026-08-09T00:00:00+00:00')
            """,
            (str(audio_path),),
        )
    clip_path = tmp_path / "data" / "clips" / "one.m4a"
    clip_path.parent.mkdir(parents=True)
    clip_path.write_bytes(b"clip")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO clips(
                id, episode_id, start_seconds, end_seconds, title, path, status, created_at
            ) VALUES (
                'clip-one', 1, 12.5, 20, '重点片段', ?, 'SUCCEEDED',
                '2026-08-09T00:00:00+00:00'
            )
            """,
            (str(clip_path),),
        )
    created = client.post("/api/lists", json={"name": "片段清单"}).json()
    assigned = client.put(f"/api/lists/{created['id']}/clips/clip-one")
    assert assigned.status_code == 200
    assert assigned.json()["list_name"] == "片段清单"
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "UPDATE clip_list_memberships SET updated_at=? WHERE clip_id=?",
            ("2026-09-26T04:00:00+00:00", "clip-one"),
        )
    member = client.get(f"/api/lists/{created['id']}").json()["clips"][0]
    assert member["added_at"] == "2026-09-26T04:00:00+00:00"
    assert member["created_at"] == "2026-08-09T00:00:00+00:00"

    detail = client.get("/api/clips/clip-one")
    assert detail.status_code == 200
    assert "path" not in detail.json()
    assert detail.json()["summary"] is None
    assert detail.json()["source_layer"] == "corrected"
    assert detail.json()["sentences"]
    assert len(detail.json()["paragraph_ids"]) == len(detail.json()["sentences"])
    assert all("paragraph_id" not in item for item in detail.json()["sentences"])
    assert all(
        item["start_seconds"] < 20 and item["end_seconds"] > 12.5
        for item in detail.json()["sentences"]
    )
    assert client.get("/api/episodes/1").json()["clips"][0]["list_name"] == "片段清单"
    removed = client.delete("/api/clips/clip-one/list")
    assert removed.status_code == 200
    assert client.get("/api/episodes/1").json()["clips"][0]["list_name"] is None
    deleted = client.delete("/api/clips/clip-one")
    assert deleted.status_code == 200
    assert not clip_path.exists()
    assert client.delete("/api/clips/clip-one").status_code == 404
    assert client.get("/api/clips/clip-one").status_code == 404


def test_create_clip_persists_a_decodable_file_and_deletes_it(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = seeded_client(tmp_path)
    source = _add_local_episode_audio(tmp_path)
    commands = _install_fake_clip_media_tools(monkeypatch)
    monkeypatch.setenv("PNLAB_FFMPEG_BINARY", "/opt/test/bin/ffmpeg")

    response = client.post(
        "/api/clips",
        json={
            "episode_id": 1,
            "start_seconds": 12.5,
            "end_seconds": 20,
            "title": "重点片段",
        },
    )

    assert response.status_code == 200
    clip = response.json()
    clip_path = Path(clip["path"])
    assert clip["status"] == "SUCCEEDED"
    assert clip_path.is_relative_to(tmp_path / "data" / "clips")
    assert clip_path.read_bytes() == b"decodable-clip"
    ffmpeg_command = next(command for command in commands if Path(command[0]).name == "ffmpeg")
    assert ffmpeg_command[0] == "/opt/test/bin/ffmpeg"
    assert ffmpeg_command[ffmpeg_command.index("-i") + 1] == str(source.resolve())
    assert ffmpeg_command[ffmpeg_command.index("-t") + 1] == "7.500"
    assert "+faststart" in ffmpeg_command
    assert client.get(f"/api/clips/{clip['id']}/audio").content == b"decodable-clip"
    assert client.get("/api/episodes/1").json()["clips"][0]["id"] == clip["id"]
    # Source excerpt comes from the real interval, not the Clip title.
    listed = client.get("/api/clips").json()[0]
    assert "国际足联" in listed["excerpt"]
    assert listed["excerpt"] != clip["title"]

    deleted = client.delete(f"/api/clips/{clip['id']}")
    assert deleted.status_code == 200
    assert not clip_path.exists()
    assert client.get(f"/api/clips/{clip['id']}/audio").status_code == 404


def test_clip_excerpt_orders_overlap_and_excludes_boundary_neighbors(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("DELETE FROM segments")
        for start, end, content in [
            (19, 22, "最后"),
            (0, 10, "前邻"),
            (20, 24, "后邻"),
            (8, 12, "最先"),
            (12, 19, "中间"),
        ]:
            connection.execute(
                "INSERT INTO segments(episode_id,start_seconds,end_seconds,text) VALUES(1,?,?,?)",
                (start, end, content),
            )
        connection.execute(
            """INSERT INTO clips(
                id,episode_id,start_seconds,end_seconds,title,path,status,created_at)
            VALUES('excerpt',1,10,20,'不能当作正文','unused','SUCCEEDED','2026-09-25')"""
        )
    result = client.get("/api/clips").json()[0]
    assert result["excerpt"] == "最先中间最后"
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("DELETE FROM segments")
    assert client.get("/api/clips").json()[0]["excerpt"] == ""


def test_create_clip_rejects_ranges_outside_audio_and_removes_failed_output(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = seeded_client(tmp_path)
    _add_local_episode_audio(tmp_path)
    commands = _install_fake_clip_media_tools(monkeypatch)

    outside = client.post(
        "/api/clips",
        json={"episode_id": 1, "start_seconds": 235, "end_seconds": 250, "title": "越界"},
    )

    assert outside.status_code == 400
    assert not any(Path(command[0]).name == "ffmpeg" for command in commands)

    commands.clear()
    _install_fake_clip_media_tools(monkeypatch, ffmpeg_returncode=1)
    failed = client.post(
        "/api/clips",
        json={"episode_id": 1, "start_seconds": 12.5, "end_seconds": 20, "title": "失败"},
    )

    assert failed.status_code == 500
    assert client.get("/api/clips").json() == []
    assert client.get("/api/episodes/1").json()["clips"] == []
    assert list((tmp_path / "data" / "clips").glob("*.m4a")) == []


def test_clip_excerpt_is_display_only_and_preserves_english_words(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    source = "诺 和 诺 德 上 市。 Hello world."
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE segments SET text=?, speaker='A'", (source,))
        connection.execute("""INSERT INTO clips
            (id,episode_id,start_seconds,end_seconds,title,path,status,created_at)
            VALUES('display-only',1,12.5,20,'标题','unused','SUCCEEDED','2026-09-26')""")
    assert client.get("/api/clips").json()[0]["excerpt"] == "诺和诺德上市。 Hello world."
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert connection.execute("SELECT text, speaker FROM segments").fetchone() == (source, "A")
