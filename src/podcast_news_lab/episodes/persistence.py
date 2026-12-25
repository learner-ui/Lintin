"""Episode read-side persistence and managed transcript artifact resolution."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id
from podcast_news_lab.accounts.visibility import public_episode_sql, visible_episode_sql
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.detail_service import EpisodeNotFoundError


class ArtifactFileNotFound(FileNotFoundError):
    """An artifact row exists but its managed file is not present."""


class CorrectedTranscriptNotFound(FileNotFoundError):
    """No faithful or AI-corrected transcript file is available."""


class EpisodePersistence:
    """Own episode/artifact SQL and the managed transcript path policy.

    Services receive these methods as explicit ports.  This module has no
    FastAPI dependency, so HTTP routes remain responsible for status mapping.
    """

    def __init__(self, database: Database, data_root: Path) -> None:
        self.database = database
        self.data_root = data_root.resolve()

    def episode_row(self, episode_id: int) -> sqlite3.Row:
        # Guests hold no visibility grants, so their "visible" set is the public catalog.
        if current_actor().guest:
            visible = public_episode_sql("e.id")
        else:
            visible = visible_episode_sql("e.id", current_user_id())
        with self.database.connect() as connection:
            row = connection.execute(
                f"""
                SELECT e.*, p.title AS podcast_title, p.author AS podcast_author,
                       p.image_url AS podcast_image_url,
                       e.image_url AS episode_image_url, p.id AS podcast_id
                FROM episodes e
                JOIN podcasts p ON p.id=e.podcast_id
                WHERE e.id=? AND {visible}
                """,
                (episode_id,),
            ).fetchone()
        # Someone else's private episode is indistinguishable from a missing one.
        if row is None:
            raise EpisodeNotFoundError
        return row

    def artifact(self, episode_id: int, kind: str) -> sqlite3.Row | None:
        with self.database.connect() as connection:
            return connection.execute(
                "SELECT * FROM artifacts WHERE episode_id=? AND kind=?",
                (episode_id, kind),
            ).fetchone()

    def artifact_file(self, item: sqlite3.Row | dict[str, Any], fallback_name: str) -> Path:
        stored = Path(str(item["path"]))
        candidates = (
            stored,
            self.data_root / fallback_name,
            self.data_root / "transcripts" / stored.name,
        )
        for candidate in candidates:
            resolved = candidate.resolve()
            if not resolved.is_relative_to(self.data_root):
                continue
            if resolved.is_file():
                return resolved
        raise ArtifactFileNotFound(str(stored))

    def raw_corrected_path(self, episode_id: int) -> Path:
        item = self.artifact(episode_id, "transcript_corrected")
        if item is not None:
            try:
                return self.artifact_file(item, f"transcripts/{episode_id}.corrected.md")
            except ArtifactFileNotFound:
                pass
        fallback = self.data_root / "transcripts" / f"{episode_id}.corrected.md"
        if fallback.is_file():
            return fallback.resolve()
        raise CorrectedTranscriptNotFound(str(fallback))

    def has_processed_content(self, episode_id: int) -> bool:
        """What a hosted episode page hides until unlocked: a corrected transcript (managed or
        legacy file) or AI knowledge. Older episodes may have either without the artifact row
        that ``has_source_transcript`` requires."""
        return (
            self.detail_corrected_path(episode_id) is not None
            or self.latest_ai_output(episode_id, "knowledge") is not None
        )

    def has_source_transcript(self, episode_id: int) -> bool:
        """Check that the faithful corrected artifact and its managed file exist."""

        item = self.artifact(episode_id, "transcript_corrected")
        if item is None or item["status"] != "succeeded":
            return False
        try:
            self.artifact_file(item, f"transcripts/{episode_id}.corrected.md")
        except ArtifactFileNotFound:
            return False
        return True

    def corrected_path(self, episode_id: int) -> Path:
        ai_item = self.artifact(episode_id, "transcript_corrected_ai")
        if ai_item is not None and ai_item["status"] == "succeeded":
            try:
                return self.artifact_file(ai_item, f"transcripts/{episode_id}.ai-corrected.md")
            except ArtifactFileNotFound:
                pass
        return self.raw_corrected_path(episode_id)

    def detail_corrected_path(self, episode_id: int) -> Path | None:
        try:
            return self.corrected_path(episode_id)
        except CorrectedTranscriptNotFound:
            return None

    def corrected_file_exists(
        self,
        episode_id: int,
        *,
        corrected_path: str | None = None,
        corrected_status: str | None = None,
        ai_corrected_path: str | None = None,
        ai_corrected_status: str | None = None,
    ) -> bool:
        """Check managed corrected transcript presence from pre-joined SQL columns."""
        if ai_corrected_status == "succeeded" and ai_corrected_path:
            try:
                self.artifact_file(
                    {"path": ai_corrected_path},
                    f"transcripts/{episode_id}.ai-corrected.md",
                )
                return True
            except ArtifactFileNotFound:
                pass
        if corrected_status == "succeeded" and corrected_path:
            try:
                self.artifact_file(
                    {"path": corrected_path},
                    f"transcripts/{episode_id}.corrected.md",
                )
                return True
            except ArtifactFileNotFound:
                return False
        if corrected_status is not None and corrected_status != "succeeded":
            return False
        fallback = self.data_root / "transcripts" / f"{episode_id}.corrected.md"
        return fallback.is_file()

    def latest_ai_output(self, episode_id: int, task: str) -> dict[str, Any] | None:
        task_clause = (
            "task IN ('knowledge', 'knowledge.reduce')" if task == "knowledge" else "task=?"
        )
        task_params: tuple[Any, ...] = (episode_id,) if task == "knowledge" else (episode_id, task)
        with self.database.connect() as connection:
            row = connection.execute(
                f"""
                SELECT * FROM ai_runs
                WHERE episode_id=? AND {task_clause} AND status='SUCCEEDED'
                ORDER BY started_at DESC LIMIT 1
                """,
                task_params,
            ).fetchone()
        if row is None:
            return None
        return {
            "run_id": row["id"],
            "task": task if task == "knowledge" else row["task"],
            "provider_id": row["provider_id"],
            "provider": row["provider_name"],
            "model": row["model"],
            "api_mode": row["api_mode"],
            "reasoning_effort": row["reasoning_effort"],
            "prompt_version": row["prompt_version"],
            "input_sha256": row["input_sha256"],
            "created_at": row["started_at"],
            "latency_ms": row["latency_ms"],
            "output": json.loads(row["output_json"] or "{}"),
        }

    def transcript_segments(self, episode_id: int) -> list[dict[str, Any]]:
        """Return source transcript segments in stable playback order."""

        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT id, start_seconds, end_seconds, speaker, text, confidence
                FROM segments
                WHERE episode_id=?
                ORDER BY start_seconds, id
                """,
                (episode_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def speaker_name_evidence(self, episode_id: int) -> tuple[list[dict[str, Any]], str]:
        """Read speaker-bearing transcript and credited people without AI settings."""
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT COALESCE(source.shownotes_html, episode.description, '') AS description
                FROM episodes episode
                LEFT JOIN episode_shownotes_sources source ON source.episode_id=episode.id
                WHERE episode.id=?
                """,
                (episode_id,),
            ).fetchone()
            segments = connection.execute(
                """
                SELECT id, start_seconds, end_seconds, speaker, text, confidence
                FROM segments
                WHERE episode_id=?
                ORDER BY start_seconds, id
                """,
                (episode_id,),
            ).fetchall()
        return [dict(seg) for seg in segments], str(row["description"]) if row else ""

    def podcast_editorial_hint(self, podcast_id: int) -> dict[str, Any] | None:
        """Reuse an audited episode format as a soft podcast hint, never as a fixed route."""
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT
                    recent.id,
                    recent.episode_id,
                    json_extract(recent.output_json, '$.editorial_profile.format') AS format
                FROM (
                    SELECT r.id, r.episode_id, r.output_json, r.started_at
                    FROM ai_runs r
                    JOIN episodes e ON e.id=r.episode_id
                    WHERE e.podcast_id=? AND r.task='knowledge.plan' AND r.status='SUCCEEDED'
                    ORDER BY r.started_at DESC
                    LIMIT 20
                ) recent
                WHERE json_valid(recent.output_json)=1
                  AND json_type(recent.output_json, '$.editorial_profile')='object'
                  AND json_extract(recent.output_json, '$.editorial_profile.format') IN (
                      'news_digest', 'thematic_analysis', 'interview', 'narrative', 'mixed'
                  )
                ORDER BY recent.started_at DESC
                LIMIT 1
                """,
                (podcast_id,),
            ).fetchone()
        if row is None:
            return None
        return {
            "format": str(row["format"]),
            "source_episode_id": row["episode_id"],
            "source_run_id": row["id"],
            "role": "soft_hint_episode_can_override",
        }
