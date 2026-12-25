"""Pure input projections for transcript cleanup requests."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from typing import Any

from podcast_news_lab.presentation import plain_text
from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate

TRANSCRIPT_CLEANUP_MAX_CHARS = 48_000


def build_transcript_cleanup_batches(
    segments: list[dict[str, Any]],
    *,
    max_chars: int = TRANSCRIPT_CLEANUP_MAX_CHARS,
) -> list[list[dict[str, Any]]]:
    """Keep cleanup requests bounded while preserving one item per source segment."""

    batches: list[list[dict[str, Any]]] = []
    current: list[dict[str, Any]] = []
    current_chars = 0
    for segment in segments:
        item = {
            "segment_id": str(segment["id"]),
            "start_seconds": float(segment["start_seconds"]),
            "end_seconds": float(segment["end_seconds"]),
            "speaker": segment.get("speaker"),
            "raw_text": str(segment["text"]),
            "candidate_text": normalize_cleanup_candidate(str(segment["text"])),
        }
        item_chars = len(json.dumps(item, ensure_ascii=False))
        if current and current_chars + item_chars > max_chars:
            batches.append(current)
            current = []
            current_chars = 0
        current.append(item)
        current_chars += item_chars
    if current:
        batches.append(current)
    return batches


def transcript_cleanup_glossary(
    *,
    episode_title: str,
    podcast_title: str,
    podcast_author: str,
    description: str,
    transcript_language: str,
    segments: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Build bounded context hints without treating model knowledge as evidence."""

    show_notes = plain_text(description)[:8000]
    candidate_text = " ".join(
        str(item.get("candidate_text") or "").strip()
        for item in segments
        if item.get("candidate_text")
    )
    # Keep the context bounded, but retain both the opening and closing of the
    # episode so late-mentioned guests, brands and product names can still be
    # disambiguated without duplicating the full transcript in every request.
    context_limit = 12_000
    if len(candidate_text) > context_limit:
        half = context_limit // 2
        candidate_text = f"{candidate_text[:half]}\n…\n{candidate_text[-half:]}"
    source = " ".join([episode_title, podcast_title, podcast_author, show_notes, candidate_text])
    latin_terms = re.findall(r"\b[A-Z][A-Za-z0-9]*(?:[ .'-][A-Za-z0-9]+){0,3}\b", source)
    return {
        "latin_terms": sorted({term.strip() for term in latin_terms if len(term.strip()) >= 2})[
            :80
        ],
        "episode_title": episode_title,
        "podcast_title": podcast_title,
        "podcast_author": podcast_author,
        "transcript_language": transcript_language,
        "show_notes": show_notes,
        "transcript_context_excerpt": candidate_text,
        "verified_context": [episode_title, podcast_title, podcast_author, show_notes],
    }
