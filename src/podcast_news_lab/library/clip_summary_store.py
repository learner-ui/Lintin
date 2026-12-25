"""Transactional claim and publication of one clip's derived summary."""

import json
from datetime import UTC, datetime, timedelta
from typing import Any

from podcast_news_lab.db import Database, now_iso


class ClipSummaryConflict(ValueError):
    pass


class ClipSummaryStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def clip_for_request(self, request_id: str) -> str | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT clip_id FROM clip_summaries WHERE request_id=?", (request_id,)
            ).fetchone()
        return str(row["clip_id"]) if row else None

    def read(self, clip_id: str) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            self._expire_interrupted(connection, clip_id)
            row = connection.execute(
                "SELECT * FROM clip_summaries WHERE clip_id=?", (clip_id,)
            ).fetchone()
        if row is None:
            return None
        value = dict(row)
        value["summary"] = json.loads(value.pop("summary_json") or "null")
        return value

    @staticmethod
    def _expire_interrupted(connection, clip_id: str) -> None:
        # Match the existing AI run's ten-minute recovery window. This only
        # exposes an unknown outcome; it never submits another provider request.
        cutoff = (datetime.now(UTC) - timedelta(minutes=10)).isoformat()
        connection.execute(
            """UPDATE clip_summaries SET status='FAILED', error=?, updated_at=?
            WHERE clip_id=? AND status='RUNNING' AND updated_at<?""",
            (
                "Generation was interrupted; the provider outcome is unknown. "
                "Confirm a new attempt before retrying.",
                now_iso(),
                clip_id,
                cutoff,
            ),
        )

    def claim(self, clip_id: str, request_id: str, fingerprint: str) -> bool:
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._expire_interrupted(connection, clip_id)
            row = connection.execute(
                "SELECT * FROM clip_summaries WHERE clip_id=?", (clip_id,)
            ).fetchone()
            if row is not None:
                if row["status"] == "RUNNING":
                    raise ClipSummaryConflict("Clip summary is still running; check its status")
                if row["status"] == "SUCCEEDED" and row["input_sha256"] == fingerprint:
                    return False
                if row["request_id"] == request_id:
                    raise ClipSummaryConflict("This attempt ended; a new confirmation is required")
            connection.execute(
                """INSERT INTO clip_summaries
                (clip_id,request_id,input_sha256,status,updated_at) VALUES(?,?,?,'RUNNING',?)
                ON CONFLICT(clip_id) DO UPDATE SET request_id=excluded.request_id,
                input_sha256=excluded.input_sha256,status='RUNNING',summary_json=NULL,
                run_id=NULL,error=NULL,updated_at=excluded.updated_at""",
                (clip_id, request_id, fingerprint, now_iso()),
            )
        return True

    def finish(
        self,
        clip_id: str,
        request_id: str,
        *,
        summary: dict | None = None,
        run_id: str | None = None,
        error: str | None = None,
    ) -> None:
        with self.database.connect() as connection:
            connection.execute(
                """UPDATE clip_summaries SET status=?,summary_json=?,run_id=?,error=?,
                updated_at=? WHERE clip_id=? AND request_id=? AND status='RUNNING'""",
                (
                    "FAILED" if error else "SUCCEEDED",
                    json.dumps(summary, ensure_ascii=False) if summary else None,
                    run_id,
                    error,
                    now_iso(),
                    clip_id,
                    request_id,
                ),
            )
