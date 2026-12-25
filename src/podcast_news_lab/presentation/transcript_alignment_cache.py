"""Bounded reuse of the pure display alignment; source transcripts stay untouched."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from functools import lru_cache
from threading import RLock
from typing import Any

from podcast_news_lab.transcript_text import build_timed_transcript_sentences

_alignment_lock = RLock()
_MAX_INPUT_BYTES = 16_000_000
_pending_inputs: tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[dict[str, Any]] | None,
    list[dict[str, Any]] | None,
    Sequence[dict[str, Any]],
] | None = None


@lru_cache(maxsize=8)
def _aligned(digest: str) -> tuple[dict[str, Any], ...]:
    assert _pending_inputs is not None, f"missing alignment inputs for {digest}"
    sections, segments, outline, speakers, words = _pending_inputs
    return tuple(
        build_timed_transcript_sentences(
            sections, segments, outline, speakers, word_timestamps=words
        )
    )


def cached_timed_transcript_sentences(
    sections: list[dict[str, Any]],
    segments: list[dict[str, Any]],
    outline: list[dict[str, Any]] | None = None,
    speaker_turns: list[dict[str, Any]] | None = None,
    *,
    word_timestamps: Sequence[dict[str, Any]] = (),
) -> list[dict[str, Any]]:
    global _pending_inputs
    # Every timing/content input is included, not just episode id or file mtime.
    encoded = json.dumps(
        [sections, segments, outline, speaker_turns, list(word_timestamps)],
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    if len(encoded) > _MAX_INPUT_BYTES:
        return build_timed_transcript_sentences(
            sections, segments, outline, speaker_turns, word_timestamps=word_timestamps
        )
    digest = hashlib.sha256(encoded).hexdigest()
    # lru_cache alone permits duplicate cold computation from concurrent requests.
    with _alignment_lock:
        _pending_inputs = (sections, segments, outline, speaker_turns, word_timestamps)
        try:
            result = _aligned(digest)
        finally:
            _pending_inputs = None
    # Sentence records contain only scalar primitives (int/float/str/None).
    return [dict(item) for item in result]
