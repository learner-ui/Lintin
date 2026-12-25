"""Startup recovery for resources owned by the jobs domain."""

from __future__ import annotations

from podcast_news_lab.db import Database, now_iso


def recover_running_jobs(database: Database) -> int:
    """Mark jobs left behind by a previous process as stale.

    Job recovery is deliberately kept next to the job manager instead of the
    FastAPI factory.  The operation is idempotent and only touches rows that
    were running when the process exited; the caller can therefore safely run
    it during every application startup.
    """

    with database.connect() as connection:
        cursor = connection.execute(
            "UPDATE processing_jobs SET status='STALE', finished_at=? WHERE status='RUNNING'",
            (now_iso(),),
        )
        connection.execute("PRAGMA optimize")
    return int(cursor.rowcount)
