from __future__ import annotations

import time
from pathlib import Path

from tests.api.support import seeded_client


def test_health_is_cheap_and_reports_migration_state(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    started = time.monotonic()
    response = client.get("/api/health")
    elapsed = time.monotonic() - started

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    # The deep check must not run implicitly: PRAGMA integrity_check is O(db size).
    assert payload["database_integrity"] == "not_checked"
    assert payload["schema_migrations"] > 0
    assert payload["database_bytes"] > 0
    assert payload["paid_api_used"] is False
    assert elapsed < 1.0


def test_integrity_check_runs_only_when_requested(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    response = client.get("/api/health/integrity")

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["database_integrity"] == "ok"
    assert payload["elapsed_ms"] >= 0
    assert payload["timeout_seconds"] > 0
    assert payload["checked_at"]


def test_integrity_check_stops_at_the_deadline(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    started = time.monotonic()
    payload = client.get("/api/health/integrity", params={"timeout_seconds": 0}).json()
    elapsed = time.monotonic() - started

    assert payload["status"] == "timeout"
    assert payload["database_integrity"] == "interrupted"
    assert elapsed < 2.0
