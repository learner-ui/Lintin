"""Narrow compatibility seams for legacy application-factory callers.

Runtime resources, providers, and lifecycle objects remain part of explicit
composition. The persistence bridge below only preserves historical callback
and HTTP error behavior until all Episode services expose domain errors.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from podcast_news_lab.episodes.detail_service import EpisodeNotFoundError
from podcast_news_lab.episodes.persistence import (
    ArtifactFileNotFound,
    CorrectedTranscriptNotFound,
    EpisodePersistence,
)


@dataclass(frozen=True)
class AppCompatibility:
    """Pure-function overrides kept for historical ``web_api`` patching."""

    rank_related_episodes: Callable[[Any, list[Any]], list[Any]] | None = None
    build_timed_transcript_sentences: Callable[..., list[dict[str, Any]]] | None = None
    build_transcript_cleanup_batches: (
        Callable[[list[dict[str, Any]]], list[list[dict[str, Any]]]] | None
    ) = None
    knowledge_map_chunk_max_chars: int | None = None


class EpisodePersistenceCompatibility:
    """Preserve legacy Episode ports while keeping SQL in persistence."""

    def __init__(self, persistence: EpisodePersistence) -> None:
        self.persistence = persistence

    def latest_ai_output(self, episode_id: int, task: str) -> dict[str, Any] | None:
        return self.persistence.latest_ai_output(episode_id, task)

    def transcript_segments(self, episode_id: int) -> list[dict[str, Any]]:
        return self.persistence.transcript_segments(episode_id)

    def has_source_transcript(self, episode_id: int) -> bool:
        return self.persistence.has_source_transcript(episode_id)

    def episode_row(self, episode_id: int) -> sqlite3.Row:
        try:
            return self.persistence.episode_row(episode_id)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    def artifact(self, episode_id: int, kind: str) -> sqlite3.Row | None:
        return self.persistence.artifact(episode_id, kind)

    def artifact_file(self, item: sqlite3.Row | dict[str, Any], fallback_name: str) -> Path:
        try:
            return self.persistence.artifact_file(item, fallback_name)
        except ArtifactFileNotFound as exc:
            raise HTTPException(404, "Export file is missing") from exc

    def raw_corrected_path(self, episode_id: int) -> Path:
        try:
            return self.persistence.raw_corrected_path(episode_id)
        except CorrectedTranscriptNotFound as exc:
            raise HTTPException(404, "Corrected transcript is not available") from exc

    def corrected_path(self, episode_id: int) -> Path:
        try:
            return self.persistence.corrected_path(episode_id)
        except CorrectedTranscriptNotFound as exc:
            raise HTTPException(404, "Corrected transcript is not available") from exc

    def detail_corrected_path(self, episode_id: int) -> Path | None:
        return self.persistence.detail_corrected_path(episode_id)

    def corrected_file_exists(
        self,
        episode_id: int,
        *,
        corrected_path: str | None = None,
        corrected_status: str | None = None,
        ai_corrected_path: str | None = None,
        ai_corrected_status: str | None = None,
    ) -> bool:
        return self.persistence.corrected_file_exists(
            episode_id,
            corrected_path=corrected_path,
            corrected_status=corrected_status,
            ai_corrected_path=ai_corrected_path,
            ai_corrected_status=ai_corrected_status,
        )
