from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.transcript_text import (
    build_timed_transcript_sentences,
    parse_markdown_sections,
)

CORRECTED_INDEX_VERSION = "corrected-window-v1"


@dataclass(frozen=True)
class CorrectedChunk:
    position: int
    start_seconds: float
    end_seconds: float
    speaker: str | None
    text: str
    content_fingerprint: str


@dataclass(frozen=True)
class CorrectedIndexSync:
    episode_id: int
    status: str
    chunk_count: int = 0
    reason: str | None = None


def build_corrected_chunks(
    timed_sentences: list[dict[str, Any]],
    *,
    min_chars: int = 180,
    max_chars: int = 520,
    max_duration_seconds: float = 90.0,
) -> list[CorrectedChunk]:
    """Build stable, non-overlapping evidence windows from faithful sentences."""
    if min_chars < 1 or max_chars < min_chars or max_duration_seconds <= 0:
        raise ValueError("invalid corrected chunk limits")

    chunks: list[CorrectedChunk] = []
    current: list[dict[str, Any]] = []

    def flush() -> None:
        if not current:
            return
        text = "".join(str(item["text"]).strip() for item in current).strip()
        if not text:
            current.clear()
            return
        speakers = {
            str(item["speaker"]).strip()
            for item in current
            if item.get("speaker") and str(item["speaker"]).strip()
        }
        start_seconds = float(current[0]["start_seconds"])
        end_seconds = max(start_seconds + 0.05, float(current[-1]["end_seconds"]))
        fingerprint_payload = json.dumps(
            {
                "version": CORRECTED_INDEX_VERSION,
                "start_seconds": round(start_seconds, 3),
                "end_seconds": round(end_seconds, 3),
                "speaker": next(iter(speakers)) if len(speakers) == 1 else None,
                "text": text,
            },
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        chunks.append(
            CorrectedChunk(
                position=len(chunks),
                start_seconds=round(start_seconds, 3),
                end_seconds=round(end_seconds, 3),
                speaker=next(iter(speakers)) if len(speakers) == 1 else None,
                text=text,
                content_fingerprint=hashlib.sha256(
                    fingerprint_payload.encode("utf-8")
                ).hexdigest(),
            )
        )
        current.clear()

    for sentence in timed_sentences:
        if sentence.get("kind") != "sentence":
            flush()
            continue
        text = str(sentence.get("text") or "").strip()
        if not text:
            continue
        if current:
            combined_chars = sum(len(str(item["text"]).strip()) for item in current) + len(text)
            duration = float(sentence["end_seconds"]) - float(current[0]["start_seconds"])
            current_speakers = {
                str(item["speaker"]).strip()
                for item in current
                if item.get("speaker") and str(item["speaker"]).strip()
            }
            next_speaker = str(sentence.get("speaker") or "").strip()
            speaker_changed = bool(
                next_speaker
                and current_speakers
                and next_speaker not in current_speakers
                and sum(len(str(item["text"]).strip()) for item in current) >= min_chars
            )
            if combined_chars > max_chars or duration > max_duration_seconds or speaker_changed:
                flush()
        current.append(sentence)
    flush()
    return chunks


def sync_corrected_transcript_chunks(
    database: Database,
    data_root: Path,
    *,
    episode_ids: list[int] | None = None,
) -> list[CorrectedIndexSync]:
    """Rebuild corrected chunks for succeeded artifacts while preserving raw evidence."""
    params: tuple[object, ...] = ()
    episode_clause = ""
    if episode_ids:
        placeholders = ",".join("?" for _ in episode_ids)
        episode_clause = f" AND artifact.episode_id IN ({placeholders})"
        params = tuple(episode_ids)
    with database.connect() as connection:
        artifacts = connection.execute(
            f"""
            SELECT artifact.episode_id, artifact.path
            FROM artifacts artifact
            WHERE artifact.kind='transcript_corrected'
              AND artifact.status='succeeded'
              {episode_clause}
            ORDER BY artifact.episode_id
            """,  # noqa: S608 - placeholders are generated from integer ids only
            params,
        ).fetchall()

    results: list[CorrectedIndexSync] = []
    for artifact in artifacts:
        episode_id = int(artifact["episode_id"])
        path = _corrected_artifact_path(data_root, episode_id, str(artifact["path"]))
        if path is None:
            results.append(
                CorrectedIndexSync(episode_id, "SKIPPED", reason="corrected artifact is missing")
            )
            continue
        try:
            markdown = path.read_text(encoding="utf-8")
        except OSError as exc:
            results.append(CorrectedIndexSync(episode_id, "SKIPPED", reason=str(exc)[:300]))
            continue
        with database.connect() as connection:
            segments = [
                dict(row)
                for row in connection.execute(
                    """
                    SELECT start_seconds, end_seconds, speaker, text
                    FROM segments WHERE episode_id=? ORDER BY start_seconds, id
                    """,
                    (episode_id,),
                ).fetchall()
            ]
        if not segments:
            results.append(CorrectedIndexSync(episode_id, "SKIPPED", reason="raw segments missing"))
            continue
        _, sections = parse_markdown_sections(markdown)
        timed_sentences = build_timed_transcript_sentences(sections, segments)
        chunks = build_corrected_chunks(timed_sentences)
        if not chunks:
            results.append(
                CorrectedIndexSync(episode_id, "SKIPPED", reason="corrected transcript is empty")
            )
            continue
        timestamp = datetime.now(UTC).isoformat()
        with database.transaction() as connection:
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
                        CORRECTED_INDEX_VERSION,
                        timestamp,
                        timestamp,
                    )
                    for chunk in chunks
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
        results.append(CorrectedIndexSync(episode_id, "INDEXED", chunk_count=len(chunks)))
    return results


def _corrected_artifact_path(data_root: Path, episode_id: int, stored_path: str) -> Path | None:
    direct = Path(stored_path).expanduser()
    if direct.is_file():
        return direct
    fallback = data_root / "transcripts" / f"{episode_id}.corrected.md"
    return fallback if fallback.is_file() else None
