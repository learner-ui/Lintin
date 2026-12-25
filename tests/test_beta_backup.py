import json
import sqlite3
from pathlib import Path

import pytest

from scripts.deployment import backup_beta


@pytest.fixture
def backup_paths(tmp_path: Path, monkeypatch):
    for name in ("DATA", "BACKUPS", "CONFIG", "UNITS", "CURRENT", "UFW"):
        path = tmp_path / name.lower()
        path.mkdir()
        monkeypatch.setattr(backup_beta, name, path)
    monkeypatch.setattr(backup_beta, "SECURITY_CONFIGS", {})
    for unit in (
        "lintin-api.service",
        "lintin-web.service",
        "lintin-backup.service",
        "lintin-backup.timer",
    ):
        (backup_beta.UNITS / unit).write_text("unit")
    (backup_beta.CURRENT / "deployment-manifest.json").write_text("{}")
    (backup_beta.CONFIG / "beta.env").write_text("PNLAB_BETA_READ_ONLY=1")
    (backup_beta.DATA / "transcripts").mkdir()
    (backup_beta.DATA / "transcripts/8612.corrected.md").write_text("paid transcript")
    (backup_beta.DATA / "ai").mkdir()
    (backup_beta.DATA / "ai/8612.summary.json").write_text("{}")
    (backup_beta.DATA / "ai/8612.preview.mp3").write_bytes(b"stray media")
    (backup_beta.DATA / "audio").mkdir()
    (backup_beta.DATA / "audio/8612.m4a").write_bytes(b"public episode audio")
    (backup_beta.DATA / "uploads").mkdir()
    (backup_beta.DATA / "uploads/private.wav").write_bytes(b"private upload")
    (backup_beta.DATA / "secrets").mkdir()
    (backup_beta.DATA / "secrets/ai-provider.key").write_text("synthetic-provider-key")
    return backup_beta


def test_backup_includes_committed_wal_and_publishes_complete_snapshot(backup_paths):
    module = backup_paths
    writer = sqlite3.connect(module.DATA / "beta.sqlite3")
    try:
        writer.execute("PRAGMA journal_mode=WAL")
        writer.execute("PRAGMA wal_autocheckpoint=0")
        writer.execute("CREATE TABLE evidence(value TEXT)")
        writer.execute("INSERT INTO evidence VALUES ('committed-in-wal')")
        writer.commit()
        assert (module.DATA / "beta.sqlite3-wal").stat().st_size > 0
        module.main()
        snapshots = list(module.BACKUPS.iterdir())
        assert len(snapshots) == 1
        snapshot = snapshots[0]
        assert not snapshot.name.endswith(".partial")
        assert snapshot.stat().st_mode & 0o777 == 0o700
        with sqlite3.connect(snapshot / "data/beta.sqlite3") as restored:
            assert restored.execute("SELECT value FROM evidence").fetchone() == (
                "committed-in-wal",
            )
            assert restored.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert (snapshot / "data/transcripts/8612.corrected.md").read_text() == "paid transcript"
        assert (snapshot / "data/ai/8612.summary.json").is_file()
        for excluded in ("audio", "uploads", "secrets", "ai/8612.preview.mp3"):
            assert not (snapshot / "data" / excluded).exists(), excluded
        # A self-contained database file: restoring it alone must not lose WAL pages.
        assert not (snapshot / "data/beta.sqlite3-wal").exists()
        assert not (snapshot / "data/beta.sqlite3-shm").exists()
        assert (snapshot / "lintin-backup.timer").is_file()
        assert (snapshot / "config/beta.env").is_file()
        assert json.loads((snapshot / "release.json").read_text())["release"] == str(module.CURRENT)
    finally:
        writer.close()


def test_backup_failure_never_publishes_a_complete_snapshot(backup_paths):
    module = backup_paths
    with sqlite3.connect(module.DATA / "beta.sqlite3") as database:
        database.execute("CREATE TABLE evidence(value TEXT)")
    (module.CURRENT / "deployment-manifest.json").unlink()
    with pytest.raises(FileNotFoundError):
        module.main()
    snapshots = list(module.BACKUPS.iterdir())
    assert len(snapshots) == 1
    assert snapshots[0].name.endswith(".partial")


def test_prune_keeps_newest_complete_snapshots_and_leaves_other_copies(backup_paths):
    module = backup_paths
    names = [f"202610{day:02d}T033000Z" for day in range(1, 11)]
    for name in [*names, "20261011T033000Z.partial", "restore-check-20261024T041000Z"]:
        (module.BACKUPS / name).mkdir()
    removed = module.prune(7)
    assert [path.name for path in removed] == names[:3]
    assert sorted(path.name for path in module.BACKUPS.iterdir()) == sorted(
        [*names[3:], "20261011T033000Z.partial", "restore-check-20261024T041000Z"]
    )


def test_backup_rejects_keeping_no_snapshots(backup_paths, monkeypatch):
    monkeypatch.setenv("PNLAB_BACKUP_KEEP", "0")
    with pytest.raises(ValueError):
        backup_paths.main()
    assert list(backup_paths.BACKUPS.iterdir()) == []
