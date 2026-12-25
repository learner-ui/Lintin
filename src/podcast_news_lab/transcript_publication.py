"""Atomic persistence for raw and corrected episode transcript projections."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.schemas import TranscriptSegment


@dataclass(frozen=True)
class PublishedArtifact:
    kind: str
    path: Path
    sha256: str
    size_bytes: int
    model_or_tool_version: str


@dataclass(frozen=True)
class PublishedTranscriptChunk:
    position: int
    start_seconds: float
    end_seconds: float
    speaker: str | None
    text: str
    content_fingerprint: str
    index_version: str


class TranscriptPublicationStore:
    """Publish transcript evidence and its searchable projection atomically."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def publish_transcription(
        self,
        episode_id: int,
        *,
        artifacts: Sequence[PublishedArtifact],
        segments: Sequence[TranscriptSegment],
        corrected_chunks: Sequence[PublishedTranscriptChunk],
    ) -> None:
        """Publish one complete transcript version in a single SQLite transaction."""

        timestamp = now_iso()
        with self.database.transaction() as connection:
            connection.executemany(
                """
                INSERT INTO artifacts(
                    episode_id, kind, path, sha256, size_bytes, status,
                    model_or_tool_version, created_at, error_message
                ) VALUES (?, ?, ?, ?, ?, 'succeeded', ?, ?, NULL)
                ON CONFLICT(episode_id, kind) DO UPDATE SET
                    path=excluded.path,
                    sha256=excluded.sha256,
                    size_bytes=excluded.size_bytes,
                    status='succeeded',
                    model_or_tool_version=excluded.model_or_tool_version,
                    created_at=excluded.created_at,
                    error_message=NULL
                """,
                [
                    (
                        episode_id,
                        artifact.kind,
                        str(artifact.path),
                        artifact.sha256,
                        artifact.size_bytes,
                        artifact.model_or_tool_version,
                        timestamp,
                    )
                    for artifact in artifacts
                ],
            )
            connection.execute("DELETE FROM segments WHERE episode_id=?", (episode_id,))
            connection.executemany(
                """
                INSERT INTO segments(
                    episode_id, start_seconds, end_seconds, speaker, text, confidence
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        episode_id,
                        segment.start_seconds,
                        segment.end_seconds,
                        segment.speaker,
                        segment.text,
                        segment.confidence,
                    )
                    for segment in segments
                ],
            )
            connection.execute(
                "DELETE FROM transcript_chunks WHERE episode_id=? AND source_layer='corrected'",
                (episode_id,),
            )
            connection.executemany(
                """
                INSERT INTO transcript_chunks(
                    episode_id, source_segment_id, position, start_seconds, end_seconds,
                    speaker, text, source_layer, content_fingerprint, index_version,
                    embedding_status, created_at, updated_at
                ) VALUES (?, NULL, ?, ?, ?, ?, ?, 'corrected', ?, ?, 'PENDING', ?, ?)
                """,
                [
                    (
                        episode_id,
                        chunk.position,
                        chunk.start_seconds,
                        chunk.end_seconds,
                        chunk.speaker,
                        chunk.text,
                        chunk.content_fingerprint,
                        chunk.index_version,
                        timestamp,
                        timestamp,
                    )
                    for chunk in corrected_chunks
                ],
            )
            connection.execute(
                """
                UPDATE corpus_episode_memberships
                SET processing_status='SEARCHABLE', error_message=NULL,
                    searchable_at=COALESCE(searchable_at, ?), last_seen_at=?
                WHERE episode_id=?
                """,
                (timestamp, timestamp, episode_id),
            )

    def publish_corrected_projection(
        self,
        episode_id: int,
        *,
        artifact: PublishedArtifact,
        corrected_chunks: Sequence[PublishedTranscriptChunk],
    ) -> None:
        """Publish an AI corrected projection without replacing raw ASR evidence."""

        timestamp = now_iso()
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO artifacts(
                    episode_id, kind, path, sha256, size_bytes, status,
                    model_or_tool_version, created_at, error_message
                ) VALUES (?, 'transcript_corrected_ai', ?, ?, ?, 'succeeded', ?, ?, NULL)
                ON CONFLICT(episode_id, kind) DO UPDATE SET
                    path=excluded.path,
                    sha256=excluded.sha256,
                    size_bytes=excluded.size_bytes,
                    status='succeeded',
                    model_or_tool_version=excluded.model_or_tool_version,
                    created_at=excluded.created_at,
                    error_message=NULL
                """,
                (
                    episode_id,
                    str(artifact.path),
                    artifact.sha256,
                    artifact.size_bytes,
                    artifact.model_or_tool_version,
                    timestamp,
                ),
            )
            connection.execute(
                "DELETE FROM transcript_chunks WHERE episode_id=? AND source_layer='corrected'",
                (episode_id,),
            )
            connection.executemany(
                """
                INSERT INTO transcript_chunks(
                    episode_id, source_segment_id, position, start_seconds, end_seconds,
                    speaker, text, source_layer, content_fingerprint, index_version,
                    embedding_status, created_at, updated_at
                ) VALUES (?, NULL, ?, ?, ?, ?, ?, 'corrected', ?, ?, 'PENDING', ?, ?)
                """,
                [
                    (
                        episode_id,
                        chunk.position,
                        chunk.start_seconds,
                        chunk.end_seconds,
                        chunk.speaker,
                        chunk.text,
                        chunk.content_fingerprint,
                        chunk.index_version,
                        timestamp,
                        timestamp,
                    )
                    for chunk in corrected_chunks
                ],
            )
