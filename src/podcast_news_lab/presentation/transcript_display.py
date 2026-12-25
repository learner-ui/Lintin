"""Build display sentences from immutable canonical transcript evidence."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from podcast_news_lab.asr.contracts import CanonicalTranscript
from podcast_news_lab.asr.normalizer import transcript_result_from_canonical


@lru_cache(maxsize=32)
def _canonical_words(path: str, mtime_ns: int, size: int) -> tuple[dict[str, Any], ...]:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    transcript_payload = payload.get("transcript") if isinstance(payload, dict) else None
    transcript = CanonicalTranscript.model_validate(transcript_payload)
    return tuple(
        word.model_dump()
        for word in transcript.words
        if word.start_seconds is not None and word.end_seconds is not None and word.text.strip()
    )


def load_canonical_words(path: Path | None) -> list[dict[str, Any]]:
    """Use cached immutable word times for corrected-text playback alignment."""
    if path is None:
        return []
    try:
        stat = path.stat()
        return [dict(word) for word in _canonical_words(str(path), stat.st_mtime_ns, stat.st_size)]
    except (OSError, TypeError, ValueError):
        return []


def load_canonical_display_segments(path: Path | None) -> list[dict[str, Any]]:
    if path is None or not path.is_file():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        transcript_payload = payload.get("transcript") if isinstance(payload, dict) else None
        transcript = CanonicalTranscript.model_validate(transcript_payload)
        result = transcript_result_from_canonical(transcript)
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return []
    return [segment.model_dump() for segment in result.segments]
