"""Application service for local API health and library statistics."""

from __future__ import annotations

import sqlite3
import time
from datetime import UTC, datetime
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database

# A bounded deep check: 30s covers a multi-GB library on local disk while still
# keeping a stuck probe from holding a connection forever.
DEFAULT_INTEGRITY_TIMEOUT_SECONDS = 30.0
MAX_INTEGRITY_TIMEOUT_SECONDS = 600.0


class SystemService:
    """Expose read-only operational projections without HTTP concerns."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def health(self) -> dict[str, Any]:
        """Cheap liveness probe; never scans the database.

        ``PRAGMA integrity_check`` is O(database size): measured 3.5s at 380MB and
        over 20s on a cold page cache. Running it on every health request made the
        endpoint time out and held a connection for the whole scan, so the deep
        check moved to :meth:`integrity` and runs only when explicitly requested.
        """
        with self.database.connect() as connection:
            connection.execute("SELECT 1").fetchone()
            migrations = connection.execute(
                "SELECT COUNT(*) FROM schema_migrations"
            ).fetchone()[0]
            ai_runs = connection.execute(
                "SELECT COUNT(*) FROM ai_runs WHERE status='SUCCEEDED'"
            ).fetchone()[0]
        return {
            "status": "ok",
            "database_integrity": "not_checked",
            "schema_migrations": migrations,
            "database_bytes": self._database_bytes(),
            "ai_provider_runs": ai_runs,
            # This probe reaches no provider; the flag describes the request, not
            # whether a paid provider happens to be configured.
            "paid_api_used": False,
        }

    def integrity(
        self, *, timeout_seconds: float = DEFAULT_INTEGRITY_TIMEOUT_SECONDS
    ) -> dict[str, Any]:
        """Run the full SQLite integrity check, interrupting at the deadline."""
        timeout_seconds = max(0.0, min(timeout_seconds, MAX_INTEGRITY_TIMEOUT_SECONDS))
        started = time.monotonic()
        if timeout_seconds == 0:
            # A zero budget cannot complete; short-circuit instead of relying on
            # the progress handler being called before a tiny database finishes.
            return self._integrity_payload(
                status="timeout",
                result="interrupted",
                started=started,
                timeout_seconds=timeout_seconds,
            )
        deadline = started + timeout_seconds
        with self.database.connect() as connection:
            # A progress handler bounds PRAGMA execution; the statement cannot be
            # cancelled from the same thread otherwise.
            connection.set_progress_handler(
                lambda: 1 if time.monotonic() > deadline else 0, 1000
            )
            try:
                result = connection.execute("PRAGMA integrity_check").fetchone()[0]
                status = "ok" if result == "ok" else "corrupt"
            except sqlite3.OperationalError as exc:
                # Only an interrupt means "deadline hit"; an unreadable database is
                # a real error and must not be reported as a timeout.
                if "interrupt" not in str(exc).lower():
                    raise
                result, status = "interrupted", "timeout"
            finally:
                connection.set_progress_handler(None, 0)
        return self._integrity_payload(
            status=status,
            result=result,
            started=started,
            timeout_seconds=timeout_seconds,
        )

    def _integrity_payload(
        self, *, status: str, result: str, started: float, timeout_seconds: float
    ) -> dict[str, Any]:
        return {
            "status": status,
            "database_integrity": result,
            "elapsed_ms": round((time.monotonic() - started) * 1000, 1),
            "timeout_seconds": timeout_seconds,
            "checked_at": datetime.now(UTC).isoformat(),
            "database_bytes": self._database_bytes(),
        }

    def stats(self) -> dict[str, Any]:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT
                  (SELECT COUNT(*) FROM podcasts) AS podcasts,
                  (SELECT COUNT(*) FROM episodes) AS episodes,
                  (SELECT COUNT(*) FROM artifacts
                   WHERE kind='audio' AND status='succeeded') AS audio,
                  (SELECT COUNT(*) FROM artifacts
                   WHERE kind='transcript_corrected' AND status='succeeded') AS corrected,
                  (SELECT COUNT(*) FROM user_episode_state
                   WHERE user_id=? AND starred=1) AS starred,
                  (SELECT COUNT(*) FROM user_episode_state
                   WHERE user_id=? AND completed=1) AS completed
                """,
                (current_user_id(), current_user_id()),
            ).fetchone()
        return dict(row)

    def _database_bytes(self) -> int:
        try:
            return self.database.path.stat().st_size
        except OSError:
            return 0
