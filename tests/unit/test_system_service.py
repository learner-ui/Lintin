from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from podcast_news_lab.api.system_service import SystemService


class _Connection:
    def __init__(self, error: sqlite3.OperationalError) -> None:
        self.error = error
        self.progress_handler: object = None

    def __enter__(self) -> _Connection:
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def execute(self, statement: str) -> _Connection:
        raise self.error

    def set_progress_handler(self, handler: object, instructions: int) -> None:
        self.progress_handler = handler


class _Database:
    path = Path("/nonexistent/library.sqlite3")

    def __init__(self, error: sqlite3.OperationalError) -> None:
        self.connection = _Connection(error)

    def connect(self) -> _Connection:
        return self.connection


def test_integrity_reports_the_deadline_as_a_timeout() -> None:
    service = SystemService(_Database(sqlite3.OperationalError("interrupted")))  # type: ignore[arg-type]

    payload = service.integrity(timeout_seconds=5)

    assert payload["status"] == "timeout"
    assert payload["database_integrity"] == "interrupted"


def test_integrity_does_not_disguise_real_database_failures_as_timeouts() -> None:
    service = SystemService(_Database(sqlite3.OperationalError("disk I/O error")))  # type: ignore[arg-type]

    with pytest.raises(sqlite3.OperationalError, match="disk I/O error"):
        service.integrity(timeout_seconds=5)


def test_zero_timeout_short_circuits_without_touching_the_database() -> None:
    class _ExplodingDatabase:
        path = Path("/nonexistent/library.sqlite3")

        def connect(self) -> _Connection:
            raise AssertionError("a zero budget must not open the database")

    payload = SystemService(_ExplodingDatabase()).integrity(timeout_seconds=0)  # type: ignore[arg-type]

    assert payload["status"] == "timeout"
    assert payload["elapsed_ms"] >= 0
