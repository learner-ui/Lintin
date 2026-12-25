"""Persistence boundary for local processing jobs."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database, now_iso


class ProcessingJobStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def create(
        self,
        *,
        job_id: str,
        kind: str,
        command: list[str] | None,
        log_path: Path,
        episode_id: int | None,
        podcast_id: int | None,
    ) -> None:
        with self.database.connect() as connection:
            connection.execute(
                """
                INSERT INTO processing_jobs(
                    id, user_id, episode_id, podcast_id, kind, status, command_json,
                    created_at, log_path
                ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)
                """,
                (
                    job_id,
                    current_user_id(),
                    episode_id,
                    podcast_id,
                    kind,
                    json.dumps(command or [], ensure_ascii=False),
                    now_iso(),
                    str(log_path),
                ),
            )

    def mark_running(self, job_id: str) -> None:
        with self.database.connect() as connection:
            connection.execute(
                "UPDATE processing_jobs SET status='RUNNING', started_at=? WHERE id=?",
                (now_iso(), job_id),
            )

    def active_episode_job(self, episode_id: int, kind: str) -> dict[str, object] | None:
        """Return the newest queued/running job for one episode use case."""

        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT * FROM processing_jobs
                WHERE episode_id=? AND kind=? AND status IN ('PENDING', 'RUNNING')
                ORDER BY created_at DESC LIMIT 1
                """,
                (episode_id, kind),
            ).fetchone()
        return dict(row) if row is not None else None

    def active_command_job(self, kind: str, command: list[str]) -> str | None:
        """Return the queued/running job that runs exactly this command, if any."""

        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id FROM processing_jobs
                WHERE kind=? AND command_json=? AND status IN ('PENDING', 'RUNNING')
                ORDER BY created_at DESC LIMIT 1
                """,
                (kind, json.dumps(command, ensure_ascii=False)),
            ).fetchone()
        return str(row["id"]) if row is not None else None

    def episode_progress_evidence(self, job: dict[str, Any]) -> dict[str, Any]:
        """Read current-attempt activity without changing jobs or published data."""
        with self.database.connect() as connection:
            episode = connection.execute(
                "SELECT duration_seconds FROM episodes WHERE id=?", (job.get("episode_id"),)
            ).fetchone()
            artifacts = connection.execute(
                "SELECT kind, status FROM artifacts WHERE episode_id=? ORDER BY created_at, id",
                (job.get("episode_id"),),
            ).fetchall()
            runs = connection.execute(
                """
                SELECT task, status, citations_json FROM ai_runs
                WHERE episode_id=? AND ?='RUNNING'
                  AND (task='transcript.cleanup' OR task='knowledge' OR task LIKE 'knowledge.%')
                  AND julianday(started_at) >= julianday(?)
                ORDER BY julianday(started_at), rowid
                """,
                (job.get("episode_id"), job["status"], job.get("started_at")),
            ).fetchall()
            asr = connection.execute(
                """
                SELECT status FROM asr_runs WHERE processing_job_id=?
                ORDER BY attempt DESC LIMIT 1
                """,
                (job["id"],),
            ).fetchone()
        return {
            "duration_seconds": episode["duration_seconds"] if episode else None,
            "artifacts": {str(row["kind"]): str(row["status"]) for row in artifacts},
            "runs": [dict(row) for row in runs],
            "asr_status": str(asr["status"]) if asr else None,
        }

    def finish(self, job_id: str, *, status: str, error: str | None) -> None:
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE processing_jobs
                SET status=?, finished_at=?, error_message=?
                WHERE id=?
                """,
                (status, now_iso(), error, job_id),
            )
