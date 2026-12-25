"""Fail-closed validation for model-produced faithful transcript patches."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from difflib import SequenceMatcher
from typing import Any

from pydantic import ValidationError

from podcast_news_lab.transcript_cleanup_contracts import (
    TranscriptCleanupChange,
    TranscriptCleanupOutput,
    TranscriptEntityCandidate,
)
from podcast_news_lab.transcript_cleanup_rules import (
    _apply_declared_changes,
    _compact,
    _homophone_change_is_supported,
    _numeric_format_is_lossless,
    _punctuation_change_is_lossless,
    _token_merge_is_lossless,
    apply_deterministic_numeric_formatting,
    normalize_cleanup_candidate,
)

_FORBIDDEN_MARKDOWN = re.compile(r"(?:^|\n)\s*(?:```|#{1,6}\s|\[\d+\])")


def _validated_change_annotations(
    payload: Mapping[str, Any],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Reject malformed optional edits, while the required segment structure stays strict."""
    result = dict(payload)
    rejected: list[dict[str, Any]] = []
    segments = payload.get("segments")
    if not isinstance(segments, list):
        return result, rejected
    normalized = []
    for segment in segments:
        if not isinstance(segment, dict):
            normalized.append(segment)
            continue
        item = dict(segment)
        changes = item.get("changes", [])
        # Keep collection type and size violations fatal instead of hiding oversized output.
        if isinstance(changes, list) and len(changes) <= 64:
            valid = []
            for index, change in enumerate(changes):
                try:
                    valid.append(TranscriptCleanupChange.model_validate(change).model_dump())
                except ValidationError as exc:
                    fields = [
                        ".".join(str(part) for part in error["loc"]) for error in exc.errors()
                    ]
                    rejected.append(
                        {
                            "segment_id": str(item.get("segment_id", "")),
                            "change_index": index,
                            **(
                                {
                                    key: change[key]
                                    for key in ("source", "target", "type")
                                    if key in change
                                }
                                if isinstance(change, dict)
                                else {}
                            ),
                            "reason": "invalid change annotation: " + ", ".join(fields),
                        }
                    )
            item["changes"] = valid
        normalized.append(item)
    result["segments"] = normalized
    return result, rejected


def _is_suspicious_change(source: str, corrected: str) -> bool:
    source_compact = _compact(source)
    corrected_compact = _compact(corrected)
    if not source_compact or not corrected_compact:
        return True
    ratio = SequenceMatcher(None, source_compact, corrected_compact, autojunk=False).ratio()
    # Short entity corrections can have a lower ratio; long rewrites must remain close.
    threshold = 0.40 if len(source_compact) <= 12 else 0.56
    if ratio < threshold:
        return True
    return len(corrected_compact) > max(len(source_compact) * 1.9, len(source_compact) + 120)


def _validated_entity_annotations(
    payload: Mapping[str, Any],
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Optional suggestions cannot authorize text edits or invalidate valid neighbors."""
    prepared = dict(payload)
    values = prepared.get("entity_candidates", [])
    rejected: list[dict[str, Any]] = []
    if isinstance(values, list) and len(values) <= 48:
        valid = []
        for index, item in enumerate(values):
            try:
                valid.append(TranscriptEntityCandidate.model_validate(item).model_dump())
            except ValidationError:
                rejected.append({"candidate_index": index, "reason": "invalid entity annotation"})
        prepared["entity_candidates"] = valid
    # Wrong collection types and excessive counts remain fatal at the schema boundary.
    return prepared, rejected


def validate_cleanup_output(
    payload: Mapping[str, Any],
    source_segments: Sequence[Mapping[str, Any]],
    *,
    allowed_entity_context: Sequence[str] = (),
) -> dict[str, Any]:
    """Validate a model patch without allowing it to replace transcript evidence."""

    prepared, invalid_changes = _validated_change_annotations(payload)
    prepared, invalid_entities = _validated_entity_annotations(prepared)
    try:
        parsed = TranscriptCleanupOutput.model_validate(prepared)
    except ValidationError as exc:
        raise ValueError(f"Invalid transcript cleanup output: {exc}") from exc

    expected_ids = [str(item["segment_id"]) for item in source_segments]
    actual_ids = [item.segment_id for item in parsed.segments]
    if (
        len(actual_ids) != len(expected_ids)
        or len(set(actual_ids)) != len(actual_ids)
        or set(actual_ids) != set(expected_ids)
    ):
        raise ValueError("Transcript cleanup must return the same segment ids in the same order")
    reordered = actual_ids != expected_ids
    by_id = {item.segment_id: item for item in parsed.segments}
    ordered_segments = [by_id[segment_id] for segment_id in expected_ids]

    normalized: list[dict[str, Any]] = []
    rejected_segments: list[dict[str, str]] = []
    rejected_changes: list[dict[str, Any]] = list(invalid_changes)
    rejected_entity_candidates: list[dict[str, Any]] = []
    allowed_context = [
        normalize_cleanup_candidate(str(term))
        for term in allowed_entity_context
        if str(term).strip()
    ]
    for source, item in zip(source_segments, ordered_segments, strict=True):
        candidate = str(source.get("candidate_text") or source.get("raw_text") or "").strip()
        corrected = normalize_cleanup_candidate(item.corrected_text)
        if not candidate:
            raise ValueError(f"Source segment {item.segment_id} is empty")
        if _FORBIDDEN_MARKDOWN.search(corrected):
            raise ValueError(f"Source segment {item.segment_id} contains unsupported formatting")
        candidate = normalize_cleanup_candidate(candidate)
        proposed = corrected
        corrected = candidate
        errors: list[str] = [
            entry["reason"] for entry in invalid_changes if entry["segment_id"] == item.segment_id
        ]
        item_changes: list[dict[str, Any]] = []
        for change in item.changes:
            source_text = normalize_cleanup_candidate(change.source)
            target_text = normalize_cleanup_candidate(change.target)
            error: str | None = None
            phonetic_repair = (
                change.type == "homophone"
                and change.confidence >= 0.95
                and _homophone_change_is_supported(source_text, target_text)
            )
            if change.evidence == "uncertain":
                error = "uncertain correction"
            elif change.type in {"entity", "homophone"} and not phonetic_repair:
                if re.search(r"[A-Za-z]\s*(?:等|的|和|与|将|此前)$", source_text) and re.fullmatch(
                    r"[A-Za-z][A-Za-z .'-]*", target_text
                ):
                    error = "entity correction removes adjacent spoken words"
                elif change.confidence < 0.9 or not any(
                    target_text in context for context in allowed_context
                ):
                    rejected_entity_candidates.append(
                        {
                            "segment_id": item.segment_id,
                            "source_text": source_text,
                            "candidate_text": target_text,
                            "context_hint": "",
                            "confidence": change.confidence,
                        }
                    )
                    error = "entity target is not supported by local evidence"
            elif change.type == "token_merge" and not _token_merge_is_lossless(
                source_text, target_text
            ):
                error = "token merge changes token content"
            elif change.type == "numeric_format":
                if not _numeric_format_is_lossless(source_text, target_text):
                    error = "numeric value changed"
            elif change.type == "punctuation" and not _punctuation_change_is_lossless(
                source_text, target_text
            ):
                error = "punctuation change alters text"
            patch = change.model_dump()
            replayed = _apply_declared_changes(corrected, [patch]) if error is None else None
            if error is None:
                if replayed is None:
                    error = "declared changes do not reproduce corrected text"
                elif change.type == "numeric_format" and not _numeric_format_is_lossless(
                    corrected, replayed
                ):
                    error = "numeric patch changes surrounding expression"
                elif _is_suspicious_change(candidate, replayed):
                    error = "rewrote too much content"
            if error:
                errors.append(error)
                rejected_changes.append({"segment_id": item.segment_id, **patch, "reason": error})
            elif replayed is not None and replayed != corrected:
                corrected = replayed
                item_changes.append(patch)
        # Model prose is advisory. Adopt only its punctuation when its tokens
        # equal the independently validated replay, never an undeclared word.
        if corrected != proposed and _punctuation_change_is_lossless(corrected, proposed):
            item_changes.append(
                {
                    "source": corrected,
                    "target": proposed,
                    "type": "punctuation",
                    "confidence": 1.0,
                    "evidence": "deterministic_rule",
                }
            )
            corrected = proposed
        elif corrected != proposed and not errors:
            errors.append("missing change evidence")
        if errors:
            rejected_segments.append({"segment_id": item.segment_id, "reason": errors[0]})
        changed = candidate != corrected
        formatted, numeric_changes = apply_deterministic_numeric_formatting(corrected)
        if formatted != corrected:
            corrected = formatted
            changed = True
            item_changes.extend(numeric_changes)
        normalized.append(
            {
                "segment_id": item.segment_id,
                "corrected_text": corrected,
                "decision": "changed" if changed else "unchanged",
                "changes": item_changes,
            }
        )
    candidates: list[dict[str, Any]] = []
    source_by_id = {
        str(item["segment_id"]): normalize_cleanup_candidate(
            str(item.get("candidate_text") or item.get("raw_text") or "")
        )
        for item in source_segments
    }
    seen_candidates: set[tuple[str, str, str]] = set()
    candidate_items = list(parsed.entity_candidates)
    for item in rejected_entity_candidates:
        if not item.get("source_text") or not item.get("candidate_text"):
            continue
        try:
            candidate_items.append(TranscriptEntityCandidate.model_validate(item))
        except ValidationError:
            invalid_entities.append(
                {
                    "segment_id": item["segment_id"],
                    "reason": "unsupported entity candidate outside bounds",
                }
            )
    for item in candidate_items:
        segment_text = source_by_id.get(item.segment_id)
        source_text = normalize_cleanup_candidate(item.source_text)
        candidate_text = normalize_cleanup_candidate(item.candidate_text)
        key = (item.segment_id, source_text.casefold(), candidate_text.casefold())
        if (
            segment_text is None
            or source_text not in segment_text
            or source_text.casefold() == candidate_text.casefold()
            or _FORBIDDEN_MARKDOWN.search(candidate_text)
            or key in seen_candidates
        ):
            continue
        seen_candidates.add(key)
        candidates.append(
            {
                "segment_id": item.segment_id,
                "source_text": source_text,
                "candidate_text": candidate_text,
                "context_hint": normalize_cleanup_candidate(item.context_hint)[:240],
                "confidence": item.confidence,
            }
        )
    result = {
        "segments": normalized,
        "rejected_segments": rejected_segments,
        "rejected_changes": rejected_changes,
        "entity_candidates": candidates,
        "reordered_segments": reordered,
    }
    if invalid_entities:
        result["rejected_entity_candidates"] = invalid_entities
    return result


__all__ = ["validate_cleanup_output"]
