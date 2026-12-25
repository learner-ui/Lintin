"""Hosted uploads live in each user's private, size-limited space (ADR 0002)."""

import sqlite3

from podcast_news_lab.accounts import AccountStore
from podcast_news_lab.db import Database
from podcast_news_lab.download.retention import TransientAudioRetention

from .test_hosted_audio import _audio_artifact
from .test_user_isolation import _upload_as, hosted_users


def _stored_upload(tmp_path, database, user_id, digest, size):
    episode_id = _upload_as(database, user_id, digest, f"上传-{digest[:4]}")
    path = tmp_path / "data" / "uploads" / f"{digest[:8]}.m4a"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    _audio_artifact(database.path, episode_id, path, "succeeded")
    with sqlite3.connect(database.path) as connection:
        connection.execute(
            "UPDATE artifacts SET size_bytes=? WHERE episode_id=? AND kind='audio'",
            (size, episode_id),
        )
    return episode_id, path


def test_usage_counts_only_my_uploads_and_quota_rejects_without_leaving_files(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    _stored_upload(tmp_path, database, 2, "c" * 64, 300)
    assert alice.get("/api/uploads/usage").json() == {
        "used_bytes": 300,
        "limit_bytes": 100 * 1024 * 1024,
        "retention_days": 90,
    }
    assert bob.get("/api/uploads/usage").json()["used_bytes"] == 0

    AccountStore(database).set_upload_quota("a@example.com", 310)
    before = set((tmp_path / "data" / "uploads").iterdir())
    rejected = alice.post(
        "/api/uploads",
        files={"file": ("big.m4a", b"y" * 64, "audio/mp4")},
        data={"title": "超出空间"},
    )
    assert rejected.status_code == 413 and "上传空间不足" in rejected.json()["detail"]
    assert set((tmp_path / "data" / "uploads").iterdir()) == before

    AccountStore(database).set_upload_quota("a@example.com", 300)
    full = alice.post(
        "/api/uploads", files={"file": ("a.m4a", b"y", "audio/mp4")}, data={"title": "满"}
    )
    assert full.status_code == 413


def test_deleting_an_upload_frees_space_and_never_leaves_an_unowned_private_episode(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    episode_id, path = _stored_upload(tmp_path, database, 2, "d" * 64, 500)
    transcript = tmp_path / "data" / "transcripts" / f"{episode_id}.corrected.md"
    transcript.parent.mkdir(parents=True, exist_ok=True)
    transcript.write_text("私密内容")
    with sqlite3.connect(database.path) as connection:
        connection.execute(
            """INSERT INTO artifacts(episode_id, kind, path, status, created_at)
               VALUES (?, 'transcript_corrected', ?, 'succeeded', 'now')""",
            (episode_id, str(transcript)),
        )
    # The same recording uploaded by Bob gives him his own access to the episode.
    assert _upload_as(database, 3, "d" * 64, "同一录音") == episode_id

    assert bob.delete(f"/api/uploads/{episode_id + 1000}").status_code == 404
    assert alice.delete(f"/api/uploads/{episode_id}").json() == {
        "deleted": True,
        "episode_deleted": False,
    }
    assert alice.get(f"/api/episodes/{episode_id}").status_code == 404
    assert bob.get(f"/api/episodes/{episode_id}").status_code == 200
    assert alice.get("/api/uploads/usage").json()["used_bytes"] == 0
    assert path.exists() and transcript.exists()

    assert bob.delete(f"/api/uploads/{episode_id}").json()["episode_deleted"] is True
    assert not path.exists() and not transcript.exists()
    with sqlite3.connect(database.path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM episodes WHERE id=?", (episode_id,)
            ).fetchone()[0]
            == 0
        )
    assert alice.delete(f"/api/uploads/{episode_id}").status_code == 404


def test_transcription_keeps_uploaded_audio(tmp_path):
    _alice, _bob, database = hosted_users(tmp_path)
    episode_id, path = _stored_upload(tmp_path, database, 2, "e" * 64, 100)
    assert TransientAudioRetention(database, tmp_path / "data").release(episode_id) is False
    assert path.exists() and database.artifact(episode_id, "audio")["status"] == "succeeded"


def test_admin_cli_sets_and_resets_upload_quota(tmp_path, monkeypatch):
    from typer.testing import CliRunner

    from podcast_news_lab.cli import app

    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PNLAB_STORAGE_ROOT", str(tmp_path / "data"))
    monkeypatch.setenv("PNLAB_DATABASE", str(tmp_path / "data" / "server.sqlite3"))
    runner = CliRunner()
    assert runner.invoke(app, ["accounts", "invite", "m@example.com"]).exit_code == 0
    assert (
        runner.invoke(app, ["accounts", "set-upload-quota", "m@example.com", "5120"]).exit_code == 0
    )
    store = AccountStore(Database(tmp_path / "data" / "server.sqlite3"))
    assert (
        store.database.connect().execute("SELECT upload_quota_bytes FROM users").fetchone()[0]
        == 5120 * 1024 * 1024
    )
    assert (
        runner.invoke(app, ["accounts", "set-upload-quota", "m@example.com", "--default"]).exit_code
        == 0
    )
    assert runner.invoke(app, ["accounts", "set-upload-quota", "x@example.com", "1"]).exit_code == 1
    assert runner.invoke(app, ["accounts", "set-upload-quota", "m@example.com"]).exit_code == 2


def test_uploaded_audio_expires_after_retention_but_text_and_privacy_stay(tmp_path, monkeypatch):
    from typer.testing import CliRunner

    from podcast_news_lab.cli import app

    alice, bob, database = hosted_users(tmp_path)
    old_id, old_path = _stored_upload(tmp_path, database, 2, "f" * 64, 400)
    new_id, new_path = _stored_upload(tmp_path, database, 2, "9" * 64, 200)
    outside = tmp_path / "elsewhere.m4a"
    outside.write_bytes(b"not managed")
    stray_id, _ = _stored_upload(tmp_path, database, 2, "8" * 64, 50)
    _audio_artifact(database.path, stray_id, outside, "succeeded")
    with sqlite3.connect(database.path) as connection:
        connection.execute(
            "UPDATE episode_import_metadata SET created_at='2026-01-01T00:00:00+00:00' "
            "WHERE episode_id IN (?, ?)",
            (old_id, stray_id),
        )
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PNLAB_STORAGE_ROOT", str(tmp_path / "data"))
    monkeypatch.setenv("PNLAB_DATABASE", str(database.path))
    result = CliRunner().invoke(app, ["uploads", "expire", "--days", "90"])
    assert result.exit_code == 0, result.output
    assert "expired 1 uploads" in result.output
    assert not old_path.exists() and new_path.exists() and outside.exists()
    assert database.artifact(old_id, "audio")["status"] == "purged"
    assert alice.get("/api/uploads/usage").json()["used_bytes"] == 250
    # The episode stays private and readable to its uploader; only the audio is gone.
    assert alice.get(f"/api/episodes/{old_id}").status_code == 200
    assert bob.get(f"/api/episodes/{old_id}").status_code == 404
    expired = alice.get(f"/api/episodes/{old_id}/audio", follow_redirects=False)
    assert expired.status_code == 404 and "保存期限" in expired.json()["detail"]
