"""Hosted servers keep no audio after processing and store Clips as references (ADR 0001)."""

import shutil
import sqlite3
import subprocess
from pathlib import Path

import pytest

from podcast_news_lab.asr.episode_processing import ASREpisodeProcessingService
from podcast_news_lab.download.retention import TransientAudioRetention

from .test_user_isolation import _upload_as, hosted_users


def _audio_artifact(database_path: Path, episode_id: int, path: Path, status: str) -> None:
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """INSERT INTO artifacts(episode_id, kind, path, sha256, size_bytes, status,
               created_at) VALUES (?, 'audio', ?, 'abc', 10, ?, 'now')
               ON CONFLICT(episode_id, kind) DO UPDATE SET path=excluded.path,
               status=excluded.status""",
            (episode_id, str(path), status),
        )


def test_retention_removes_only_managed_audio_and_keeps_provenance(tmp_path):
    _, _, seeded = hosted_users(tmp_path / "seed")
    managed = tmp_path / "seed" / "data" / "audio" / "1.mp3"
    managed.parent.mkdir(parents=True, exist_ok=True)
    managed.write_bytes(b"downloaded")
    _audio_artifact(seeded.path, 1, managed, "succeeded")
    retention = TransientAudioRetention(seeded, tmp_path / "seed" / "data")
    assert retention.release(1) is True
    assert not managed.exists()
    row = seeded.artifact(1, "audio")
    assert (row["status"], row["sha256"], row["size_bytes"]) == ("purged", "abc", 10)
    assert retention.release(1) is False  # already purged

    outside = tmp_path / "user-music.mp3"
    outside.write_bytes(b"not ours")
    _audio_artifact(seeded.path, 1, outside, "succeeded")
    assert retention.release(1) is False
    assert outside.read_bytes() == b"not ours"


def test_processing_releases_audio_even_when_the_run_fails():
    released: list[int] = []

    class Adapter:
        closed = False

        def close(self):
            self.closed = True

    service = ASREpisodeProcessingService.__new__(ASREpisodeProcessingService)
    service.on_finished = released.append
    service.logger = __import__("logging").getLogger("test")

    def fail(*args):
        raise RuntimeError("provider failed")

    service._run_body = fail
    adapter = Adapter()
    with pytest.raises(RuntimeError, match="provider failed"):
        service._run({"id": "run"}, {"id": 42}, adapter, None, None)
    assert adapter.closed and released == [42]


def test_purged_public_audio_redirects_and_purged_uploads_explain_where_audio_is(tmp_path):
    alice, _bob, database = hosted_users(tmp_path)
    _audio_artifact(database.path, 1, tmp_path / "gone.mp3", "purged")
    redirect = alice.get("/api/episodes/1/audio", follow_redirects=False)
    assert redirect.status_code == 307
    assert redirect.headers["location"].startswith("http")

    upload_id = _upload_as(database, 2, "b" * 64, "爱丽丝上传")
    _audio_artifact(database.path, upload_id, tmp_path / "gone.m4a", "purged")
    missing = alice.get(f"/api/episodes/{upload_id}/audio", follow_redirects=False)
    assert missing.status_code == 404
    assert "保存期限" in missing.json()["detail"]


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="ffmpeg")
def test_hosted_clips_are_references_cut_by_ffmpeg_on_playback(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    source = tmp_path / "data" / "audio" / "1.m4a"
    source.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
         "-c:a", "aac", str(source)],
        check=True,
    )  # fmt: skip
    _audio_artifact(database.path, 1, source, "succeeded")

    rejected = alice.post(
        "/api/clips",
        json={"episode_id": 1, "start_seconds": 5, "end_seconds": 6, "title": "越界"},
    )
    assert rejected.status_code == 400
    created = alice.post(
        "/api/clips",
        json={"episode_id": 1, "start_seconds": 0.5, "end_seconds": 1.5, "title": "引用片段"},
    )
    assert created.status_code == 200, created.text
    clip = created.json()
    assert clip["path"] == "" and clip["status"] == "SUCCEEDED"
    assert not (tmp_path / "data" / "clips").exists() or not any(
        (tmp_path / "data" / "clips").iterdir()
    )

    audio = alice.get(f"/api/clips/{clip['id']}/audio")
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/aac"
    streamed = tmp_path / "streamed.aac"
    streamed.write_bytes(audio.content)
    duration = float(
        subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=nw=1:nk=1", str(streamed)],
            capture_output=True, text=True, check=True,
        ).stdout  # fmt: skip
    )
    assert 0.8 < duration < 1.3
    assert bob.get(f"/api/clips/{clip['id']}/audio").status_code == 404
    assert alice.delete(f"/api/clips/{clip['id']}").status_code == 200
    assert source.is_file(), "deleting a reference Clip never touches the source"
