"""Root-only snapshot of the database, generated text and deployment configuration.

This snapshot omits audio, including private uploads stored on the server.
Back up user uploads separately when the deployment requires media recovery.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path

DATA = Path("/srv/lintin/shared/beta-data")
BACKUPS = Path("/var/backups/lintin")
CONFIG = Path("/etc/lintin")
UNITS = Path("/etc/systemd/system")
CURRENT = Path("/srv/lintin/current")
SECURITY_CONFIGS = {
    "sshd-beta.conf": Path("/etc/ssh/sshd_config.d/00-lintin-beta.conf"),
    "journald-beta.conf": Path("/etc/systemd/journald.conf.d/60-lintin-beta.conf"),
    "security-upgrades.conf": Path("/etc/apt/apt.conf.d/52lintin-security-upgrades"),
}
UFW = Path("/etc/ufw")
SKIPPED_DIRS = {
    "asr-checkpoints",
    "audio",
    "backups",
    "clips",
    "exports",
    "logs",
    "news-cache",
    "secrets",
    "tmp",
    "uploads",
}
MEDIA_SUFFIXES = {
    ".aac",
    ".flac",
    ".m4a",
    ".m4b",
    ".mov",
    ".mp3",
    ".mp4",
    ".oga",
    ".ogg",
    ".opus",
    ".wav",
    ".webm",
}
SNAPSHOT_NAME = re.compile(r"\d{8}T\d{6}Z")


@contextmanager
def quiesced_services(enabled: bool):
    if not enabled:
        yield
        return
    active = []
    for unit in ("lintin-web.service", "lintin-api.service"):
        result = subprocess.run(
            ["systemctl", "is-active", unit], capture_output=True, text=True, check=False
        )
        if result.stdout.strip() == "active":
            active.append(unit)
        elif result.stdout.strip() != "inactive":
            raise RuntimeError(f"Cannot safely snapshot service in state {result.stdout.strip()}")
    try:
        if active:
            subprocess.run(["systemctl", "stop", *active], check=True)
        yield
    finally:
        if active:
            subprocess.run(["systemctl", "start", *reversed(active)], check=True)


def _data_filter(data_root: Path, database_path: Path):
    database_files = {database_path.name + suffix for suffix in ("", "-wal", "-shm", "-journal")}

    def ignore(directory: str, names: list[str]) -> set[str]:
        top_level = Path(directory) == data_root
        return {
            name
            for name in names
            if (top_level and (name in SKIPPED_DIRS or name in database_files))
            or Path(name).suffix.lower() in MEDIA_SUFFIXES
        }

    return ignore


def snapshot(data_root: Path, database_path: Path) -> Path:
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    completed = BACKUPS / stamp
    target = BACKUPS / f"{stamp}.partial"
    target.mkdir(mode=0o700)
    target_database = target / "data" / database_path.relative_to(data_root)
    target_database.parent.mkdir(parents=True)
    # SQL first: text files a committed row points to already exist when they are copied.
    with (
        closing(sqlite3.connect(database_path.as_uri() + "?mode=ro", uri=True)) as source,
        closing(sqlite3.connect(target_database)) as backup,
    ):
        source.backup(backup)
        backup.execute("PRAGMA journal_mode=DELETE")
        if backup.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError("Backup integrity check failed")
    shutil.copytree(
        data_root,
        target / "data",
        ignore=_data_filter(data_root, database_path),
        dirs_exist_ok=True,
    )
    shutil.copytree(CONFIG, target / "config")
    for unit in (
        "lintin-api.service",
        "lintin-web.service",
        "lintin-backup.service",
        "lintin-backup.timer",
    ):
        shutil.copy2(UNITS / unit, target / unit)
    for name, path in SECURITY_CONFIGS.items():
        shutil.copy2(path, target / name)
    shutil.copytree(UFW, target / "ufw")
    release = CURRENT.resolve()
    shutil.copy2(release / "deployment-manifest.json", target / "deployment-manifest.json")
    (target / "release.json").write_text(json.dumps({"release": str(release), "created_at": stamp}))
    target.rename(completed)
    print(completed)
    return completed


def prune(keep: int) -> list[Path]:
    """Remove the oldest complete snapshots; partial and restore-check copies are kept."""
    snapshots = sorted(
        path for path in BACKUPS.iterdir() if path.is_dir() and SNAPSHOT_NAME.fullmatch(path.name)
    )
    removed = snapshots[:-keep] if len(snapshots) > keep else []
    for path in removed:
        shutil.rmtree(path)
    return removed


def main() -> None:
    data_root = Path(os.environ.get("PNLAB_DATA_ROOT", str(DATA))).resolve()
    database = Path(
        os.environ.get("PNLAB_DATABASE_PATH", str(data_root / "beta.sqlite3"))
    ).resolve()
    if database == data_root or not database.is_relative_to(data_root):
        raise ValueError("Backup database must be within the managed data root")
    keep = int(os.environ.get("PNLAB_BACKUP_KEEP", "7"))
    if keep < 1:
        raise ValueError("PNLAB_BACKUP_KEEP must keep at least one snapshot")
    # The SQLite backup API is consistent while the service runs; stopping is opt-in only.
    with quiesced_services(os.environ.get("PNLAB_BACKUP_QUIESCE") == "1"):
        snapshot(data_root, database)
    prune(keep)


if __name__ == "__main__":
    main()
