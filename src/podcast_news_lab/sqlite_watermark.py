"""Zero-connection SQLite and filesystem mutation tokens for read-model caches."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any


def file_stat_token(path: Path | str | None) -> tuple[str, int, int] | None:
    """Return a fast ``os.stat`` fingerprint without calling ``Path.is_file``."""
    if path is None:
        return None
    raw = os.fspath(path)
    try:
        st = os.stat(raw)
    except OSError:
        return None
    return (raw, st.st_mtime_ns, st.st_size)


def sqlite_mutation_token(database: Any) -> tuple[object, ...] | None:
    """Read SQLite main-header and WAL-index change counters without opening a connection.

    Returns ``None`` when ``database`` is not backed by an on-disk SQLite file (such as
    unit-test mocks), signaling callers not to cache across calls.
    """
    db_path = getattr(database, "path", None)
    if not isinstance(db_path, Path):
        return None
    raw_db = os.fspath(db_path)
    try:
        db_st = os.stat(raw_db)
        fd = os.open(raw_db, os.O_RDONLY)
        try:
            os.lseek(fd, 24, os.SEEK_SET)
            db_hdr = os.read(fd, 20)
        finally:
            os.close(fd)
    except OSError:
        return None

    shm_hdr = b""
    raw_shm = f"{raw_db}-shm"
    try:
        shm_fd = os.open(raw_shm, os.O_RDONLY)
        try:
            shm_hdr = os.read(shm_fd, 48)
        finally:
            os.close(shm_fd)
    except OSError:
        shm_hdr = b""

    raw_wal = f"{raw_db}-wal"
    try:
        wal_st = os.stat(raw_wal)
        wal_meta = (wal_st.st_size, wal_st.st_mtime_ns)
    except OSError:
        wal_meta = (0, 0)

    return (raw_db, db_st.st_size, db_st.st_mtime_ns, db_hdr, shm_hdr, wal_meta)
