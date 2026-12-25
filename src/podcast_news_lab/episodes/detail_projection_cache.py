"""Bounded, watermark-verified cache for user-independent episode detail content."""

from __future__ import annotations

import copy
import hashlib
import sqlite3
import time
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from threading import RLock
from typing import Any

from podcast_news_lab.sqlite_watermark import file_stat_token

DEFAULT_DETAIL_CACHE_MAX = 64
DEFAULT_DETAIL_CACHE_TTL_SECONDS = 300.0


def episode_core_signature(episode: Mapping[str, Any]) -> tuple[Any, ...]:
    """Capture episode/podcast fields that feed the shared content projection."""
    data = dict(episode)
    return (
        data.get("id"),
        data.get("podcast_id"),
        data.get("title"),
        data.get("description"),
        data.get("published_at"),
        data.get("duration_seconds"),
        data.get("enclosure_url"),
        data.get("enclosure_type"),
        data.get("episode_url"),
        data.get("image_url"),
        data.get("updated_at"),
        data.get("podcast_title"),
        data.get("podcast_author"),
        data.get("podcast_image_url"),
    )


def hash_segments_rows(rows: list[sqlite3.Row] | list[dict[str, Any]]) -> str:
    """Digest segment rows so in-place timing or text edits immediately invalidate."""
    digest = hashlib.sha256()
    for row in rows:
        item = (
            f"{row['id']}|{row['start_seconds']}|{row['end_seconds']}|"
            f"{row['speaker']}|{row['confidence']}|{row['text']}\n"
        )
        digest.update(item.encode("utf-8"))
    return digest.hexdigest()


def query_episode_db_content_signature(
    connection: sqlite3.Connection,
    episode_id: int,
    *,
    segments_rows: list[sqlite3.Row] | None = None,
) -> tuple[
    tuple[Any, ...],
    list[sqlite3.Row],
    list[sqlite3.Row],
    sqlite3.Row | None,
    sqlite3.Row | None,
]:
    """Read episode-scoped DB state without touching user-owned tables."""
    if segments_rows is None:
        segments_rows = connection.execute(
            """
            SELECT id, start_seconds, end_seconds, speaker, text, confidence
            FROM segments WHERE episode_id=? ORDER BY start_seconds
            """,
            (episode_id,),
        ).fetchall()
    artifacts_rows = connection.execute(
        """
        SELECT kind, status, path, sha256, size_bytes, model_or_tool_version, created_at
        FROM artifacts WHERE episode_id=? ORDER BY kind
        """,
        (episode_id,),
    ).fetchall()
    ai_meta_rows = connection.execute(
        """
        SELECT id, task, started_at, input_sha256
        FROM ai_runs
        WHERE episode_id=? AND status='SUCCEEDED'
        ORDER BY started_at DESC, id DESC
        """,
        (episode_id,),
    ).fetchall()
    import_metadata = connection.execute(
        "SELECT source_type, source_url FROM episode_import_metadata WHERE episode_id=?",
        (episode_id,),
    ).fetchone()
    shownotes_source = connection.execute(
        "SELECT shownotes_html FROM episode_shownotes_sources WHERE episode_id=?",
        (episode_id,),
    ).fetchone()
    signature = (
        hash_segments_rows(segments_rows),
        tuple(
            (
                r["kind"],
                r["status"],
                r["path"],
                r["sha256"],
                r["size_bytes"],
                r["model_or_tool_version"],
                r["created_at"],
            )
            for r in artifacts_rows
        ),
        tuple((r["id"], r["task"], r["started_at"], r["input_sha256"]) for r in ai_meta_rows),
        (import_metadata["source_type"], import_metadata["source_url"])
        if import_metadata is not None
        else None,
        str(shownotes_source["shownotes_html"]) if shownotes_source is not None else None,
    )
    return signature, segments_rows, artifacts_rows, import_metadata, shownotes_source


@dataclass
class CachedEpisodeContent:
    """User-independent episode workspace projection."""

    last_db_token: tuple[object, ...]
    cached_at: float
    episode_core: tuple[Any, ...]
    db_content_signature: tuple[Any, ...]
    corrected_sha256: str
    canonical_path: Path | None
    canonical_stat: tuple[str, int, int] | None
    audio_path: Path | None
    audio_stat: tuple[str, int, int] | None
    ai_corrected_path: Path | None
    ai_corrected_stat: tuple[str, int, int] | None
    diarization_probe_path: Path | None
    diarization_stat: tuple[str, int, int] | None

    # Projected user-independent values
    title: str
    description_text: str
    description_html: str
    media: dict[str, Any]
    transcript_markdown: str
    sections: list[dict[str, Any]]
    segments: list[dict[str, Any]]
    sentences: list[dict[str, Any]]
    speaker_diarization: dict[str, Any] | None
    insights: dict[str, Any]
    artifacts: list[dict[str, Any]]
    ai_knowledge: dict[str, Any] | None
    ai_review: dict[str, Any] | None
    ai_cleanup: dict[str, Any] | None
    quality: dict[str, Any]

    def clone_fields(self) -> dict[str, Any]:
        """Return isolated mutable containers so callers cannot mutate cached state."""
        return {
            "title": self.title,
            "description_text": self.description_text,
            "description_html": self.description_html,
            "media": dict(self.media),
            "transcript_markdown": self.transcript_markdown,
            "sections": [
                {
                    "title": sec["title"],
                    "paragraphs": list(sec.get("paragraphs") or ()),
                }
                for sec in self.sections
            ],
            "segments": [dict(seg) for seg in self.segments],
            "sentences": [dict(sent) for sent in self.sentences],
            "speaker_diarization": (
                copy.deepcopy(self.speaker_diarization)
                if self.speaker_diarization is not None
                else None
            ),
            "insights": copy.deepcopy(self.insights),
            "artifacts": [dict(art) for art in self.artifacts],
            "ai_knowledge": (
                copy.deepcopy(self.ai_knowledge) if self.ai_knowledge is not None else None
            ),
            "ai_review": copy.deepcopy(self.ai_review) if self.ai_review is not None else None,
            "ai_cleanup": copy.deepcopy(self.ai_cleanup) if self.ai_cleanup is not None else None,
            "quality": dict(self.quality),
        }


class EpisodeDetailProjectionCache:
    """Thread-safe LRU cache keyed by ``(db_path, episode_id)``."""

    def __init__(
        self,
        *,
        maxsize: int = DEFAULT_DETAIL_CACHE_MAX,
        ttl_seconds: float = DEFAULT_DETAIL_CACHE_TTL_SECONDS,
    ) -> None:
        self.maxsize = max(1, maxsize)
        self.ttl_seconds = ttl_seconds
        self._lock = RLock()
        self._entries: OrderedDict[tuple[object, int], CachedEpisodeContent] = OrderedDict()

    def _files_still_match(self, entry: CachedEpisodeContent, corrected_sha256: str) -> bool:
        if entry.corrected_sha256 != corrected_sha256:
            return False
        if entry.canonical_path is not None and (
            file_stat_token(entry.canonical_path) != entry.canonical_stat
        ):
            return False
        if entry.audio_path is not None and (
            file_stat_token(entry.audio_path) != entry.audio_stat
        ):
            return False
        if entry.ai_corrected_path is not None and (
            file_stat_token(entry.ai_corrected_path) != entry.ai_corrected_stat
        ):
            return False
        return not (
            entry.diarization_probe_path is not None
            and file_stat_token(entry.diarization_probe_path) != entry.diarization_stat
        )

    def get_if_valid(
        self,
        *,
        db_token: tuple[object, ...],
        episode_id: int,
        episode_core: tuple[Any, ...],
        corrected_sha256: str,
        connection: sqlite3.Connection,
    ) -> tuple[
        dict[str, Any] | None,
        tuple[
            tuple[Any, ...],
            list[sqlite3.Row],
            list[sqlite3.Row],
            sqlite3.Row | None,
            sqlite3.Row | None,
        ]
        | None,
    ]:
        """Return ``(cloned_projection, preloaded_db_bundle_if_queried)``."""
        cache_key = (db_token[0], episode_id)
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(cache_key)
            if entry is None:
                return None, None
            if now - entry.cached_at > self.ttl_seconds:
                del self._entries[cache_key]
                return None, None
            if entry.episode_core != episode_core:
                del self._entries[cache_key]
                return None, None
            if not self._files_still_match(entry, corrected_sha256):
                del self._entries[cache_key]
                return None, None
            if entry.last_db_token == db_token:
                self._entries.move_to_end(cache_key)
                return entry.clone_fields(), None

        # Another connection wrote to SQLite (for example, playback progress). Check
        # whether any content belonging to THIS episode changed before recomputing.
        db_bundle = query_episode_db_content_signature(connection, episode_id)
        db_sig = db_bundle[0]
        with self._lock:
            entry = self._entries.get(cache_key)
            if (
                entry is not None
                and entry.episode_core == episode_core
                and entry.db_content_signature == db_sig
                and self._files_still_match(entry, corrected_sha256)
            ):
                entry.last_db_token = db_token
                entry.cached_at = now
                self._entries.move_to_end(cache_key)
                return entry.clone_fields(), None
        return None, db_bundle

    def put(self, episode_id: int, entry: CachedEpisodeContent) -> None:
        cache_key = (entry.last_db_token[0], episode_id)
        with self._lock:
            self._entries[cache_key] = entry
            self._entries.move_to_end(cache_key)
            while len(self._entries) > self.maxsize:
                self._entries.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
