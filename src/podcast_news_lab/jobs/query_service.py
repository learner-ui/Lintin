"""Read-side application service for processing jobs."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.visibility import episode_visible
from podcast_news_lab.db import Database
from podcast_news_lab.jobs.episode_progress import episode_activity, estimated_progress
from podcast_news_lab.jobs.store import ProcessingJobStore

PROCESSING_EPISODE_KINDS = (
    "LOCAL_ASR_DRAFT",
    "FAITHFUL_TRANSCRIPT_AGENT",
    "EPISODE_AI_PIPELINE",
    "ASR_EPISODE_TRANSCRIPTION",
)


def _utc_now() -> datetime:
    return datetime.now(UTC)


class JobNotFoundError(LookupError):
    """Raised when a requested processing job does not exist."""


class EpisodeNotFoundError(LookupError):
    """Raised when processing is requested for an unknown episode."""


class JobQueryService:
    """Own processing-job queries and the public progress read model.

    The service intentionally keeps the progress projection close to the job
    queries.  It reads artifact and AI-run state through the same Database
    boundary, while the HTTP router only maps not-found errors and parses
    query parameters.
    """

    def __init__(self, database: Database, *, clock: Callable[[], datetime] | None = None) -> None:
        self.database = database
        self.store = ProcessingJobStore(database)
        self.clock = clock or _utc_now

    def list_jobs(self, *, limit: int) -> list[dict[str, Any]]:
        """The acting user's jobs; their inputs (feeds, uploads) are personal (ADR 0001)."""
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM processing_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
                (current_user_id(), limit),
            ).fetchall()
        return [dict(row) for row in rows]

    def detail(self, job_id: str) -> dict[str, Any]:
        """Your own job, or the job processing an episode you can see: someone who joins a
        transcription already in progress follows the first requester's job."""
        user_id = current_user_id()
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM processing_jobs WHERE id=?", (job_id,)
            ).fetchone()
            shared = (
                row is not None
                and int(row["user_id"]) != user_id
                and row["episode_id"] is not None
                and episode_visible(connection, int(row["episode_id"]), user_id)
            )
        if row is None or (int(row["user_id"]) != user_id and not shared):
            raise JobNotFoundError
        return self.public_processing_job(row)

    def episode_processing(self, episode_id: int) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            if (
                connection.execute("SELECT id FROM episodes WHERE id=?", (episode_id,)).fetchone()
                is None
            ):
                raise EpisodeNotFoundError
            row = connection.execute(
                """
                SELECT * FROM processing_jobs
                WHERE episode_id=?
                  AND kind IN ('LOCAL_ASR_DRAFT', 'FAITHFUL_TRANSCRIPT_AGENT',
                               'EPISODE_AI_PIPELINE', 'ASR_EPISODE_TRANSCRIPTION')
                ORDER BY created_at DESC LIMIT 1
                """,
                (episode_id,),
            ).fetchone()
        return self.public_processing_job(row) if row is not None else None

    def public_processing_job(self, row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
        job = dict(row)
        status = str(job["status"])
        kind = str(job["kind"])
        projection: dict[str, Any] = {
            "stage": "queued", "progress": 5, "stage_detail": None,
            "batch_index": None, "batch_count": None,
        }
        if kind in PROCESSING_EPISODE_KINDS:
            evidence = self.store.episode_progress_evidence(job)
            projection = {
                **estimated_progress(job, evidence["duration_seconds"], now=self.clock()),
                **episode_activity(job, evidence["artifacts"], evidence["runs"],
                                   evidence["asr_status"]),
            }
        elif status == "SUCCEEDED":
            projection.update(stage="completed", progress=100)
        elif status in {"FAILED", "STALE"}:
            projection.update(stage="failed", progress=100)
        elif status == "RUNNING":
            metadata_job = kind in {
                "IMPORT_PODCAST", "REFRESH_LIBRARY", "REFRESH_PODCAST_CATALOG",
            }
            projection.update(
                stage="syncing_feed" if metadata_job else "preparing_audio",
                progress=65 if metadata_job else 12,
            )

        result_episode_id = None
        result_podcast_id = job.get("podcast_id")
        if kind == "IMPORT_PODCAST" and status == "SUCCEEDED":
            try:
                command = json.loads(str(job.get("command_json") or "[]"))
            except json.JSONDecodeError:
                command = []
            request_url = next(
                (
                    str(value)
                    for value in command
                    if isinstance(value, str) and value.startswith(("http://", "https://"))
                ),
                None,
            )
            if request_url:
                with self.database.connect() as connection:
                    imported = connection.execute(
                        """
                        SELECT episode.id AS episode_id, episode.podcast_id
                        FROM episode_import_metadata import
                        JOIN episodes episode ON episode.id=import.episode_id
                        WHERE import.request_url=?
                        ORDER BY episode.published_at DESC, episode.id DESC
                        LIMIT 1
                        """,
                        (request_url,),
                    ).fetchone()
                if imported is not None:
                    result_episode_id = int(imported["episode_id"])
                    result_podcast_id = int(imported["podcast_id"])

        return {
            "job_id": str(job["id"]),
            "episode_id": job.get("episode_id"),
            "podcast_id": job.get("podcast_id"),
            "kind": kind,
            "status": status,
            **projection,
            "created_at": job.get("created_at"),
            "started_at": job.get("started_at"),
            "finished_at": job.get("finished_at"),
            "error_message": job.get("error_message"),
            "result_episode_id": result_episode_id,
            "result_podcast_id": result_podcast_id,
        }
