"""Persistence and managed-file boundaries for spoken-heading repair.

The heading candidate and classification rules live in
``transcript_heading_repair``.  This module owns the small mutable boundary:
managed-path validation, protected-artifact evidence, coverage/review JSON and
atomic publication of the corrected transcript.  The legacy CLI keeps the
audio-window decoder and batch orchestration and re-exports these names for
existing scripts.
"""

from __future__ import annotations

import json
import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

try:
    from transcript_heading_repair import POLICY_VERSION
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_heading_repair import POLICY_VERSION

try:
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        protected_hashes,
        sha256_file,
        sha256_text,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        protected_hashes,
        sha256_file,
        sha256_text,
    )

__all__ = [
    "atomic_write_json",
    "ensure_managed_path",
    "load_json",
    "now_iso",
    "protected_hashes",
    "publish_corrected_transcript",
    "reusable_coverage_report",
    "sha256_file",
    "sha256_text",
    "update_review",
    "validate_repair_paths",
]


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def validate_repair_paths(
    *,
    transcripts: Path,
    reviews: Path,
    unprompted_dir: Path,
    output_dir: Path,
    audio_path: Path | None = None,
) -> tuple[Path, Path, Path, Path, Path | None, Path]:
    """Validate all transcript inputs/outputs under the transcript data root.

    The managed root is the parent of the transcript directory (normally
    ``data/``).  Tool binaries and model files are intentionally not included:
    they are read-only infrastructure dependencies, while every user artifact
    this workflow reads or writes remains inside this root.
    """

    resolved_transcripts = transcripts.expanduser().resolve(strict=False)
    managed_root = resolved_transcripts.parent
    resolved_reviews = ensure_managed_path(reviews, managed_root, label="reviews")
    resolved_unprompted = ensure_managed_path(
        unprompted_dir,
        managed_root,
        label="unprompted evidence",
    )
    resolved_output = ensure_managed_path(output_dir, managed_root, label="coverage output")
    resolved_audio = (
        ensure_managed_path(audio_path, managed_root, label="audio")
        if audio_path is not None
        else None
    )
    return (
        resolved_transcripts,
        resolved_reviews,
        resolved_unprompted,
        resolved_output,
        resolved_audio,
        managed_root,
    )


def reusable_coverage_report(
    *,
    coverage_path: Path,
    corrected_path: Path,
    current_protected_hashes: dict[str, str],
) -> dict[str, Any] | None:
    if not coverage_path.is_file():
        return None
    try:
        report = load_json(coverage_path)
    except (OSError, json.JSONDecodeError):
        return None
    if (
        report.get("policy_version") != POLICY_VERSION
        or report.get("gate") not in {"PASS", "NEEDS_HEADING_TEXT_REVIEW"}
        or report.get("mode") != "apply"
        or report.get("corrected_after_sha256") != sha256_file(corrected_path)
        or report.get("protected_hashes_after") != current_protected_hashes
    ):
        return None
    report["mode"] = "reuse"
    return report


def publish_corrected_transcript(
    *,
    corrected_path: Path,
    coverage_path: Path,
    episode_id: int,
    before_text: str,
    after_text: str,
    backup_dir_name: str = "before",
    managed_root: Path | None = None,
) -> bool:
    """Publish only the corrected layer, preserving a first-write rollback copy."""

    if before_text == after_text:
        return False
    if managed_root is not None:
        corrected_path = ensure_managed_path(
            corrected_path,
            managed_root,
            label="corrected transcript",
        )
        coverage_path = ensure_managed_path(
            coverage_path,
            managed_root,
            label="coverage output",
        )
    backup_path = coverage_path.parent / backup_dir_name / f"{episode_id}.corrected.md"
    backup_path.parent.mkdir(parents=True, exist_ok=True)
    if not backup_path.exists():
        shutil.copy2(corrected_path, backup_path)
    temporary = corrected_path.with_suffix(corrected_path.suffix + ".tmp")
    try:
        temporary.write_text(after_text, encoding="utf-8")
        temporary.replace(corrected_path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return True


def update_review(
    *,
    review_path: Path,
    coverage_path: Path,
    episode_results: list[dict[str, Any]],
    restored: list[dict[str, Any]],
    managed_root: Path | None = None,
) -> None:
    review = load_json(review_path)
    unresolved = [item for item in episode_results if item["decision"] == "needs_audio_review"]
    text_review_pending = [
        item
        for item in episode_results
        if item["decision"] == "restored"
        and (item.get("heading_text_review") or {}).get("status") not in {"approved", "replaced"}
    ]
    if unresolved:
        review["gate"] = "NEEDS_AUDIO_REVIEW"
    elif text_review_pending:
        review["gate"] = "NEEDS_HEADING_TEXT_REVIEW"
    else:
        review["gate"] = "PASS"
    review["reviewed_at"] = now_iso()
    method = review.setdefault("review_method", [])
    coverage_method = (
        "all ASR transition gaps before source/date-led news bodies reviewed with "
        "two differently padded local whisper.cpp decodes"
    )
    if coverage_method not in method:
        method.append(coverage_method)
    evidence = review.setdefault("evidence", {})
    evidence["spoken_heading_coverage_audit"] = str(coverage_path.resolve())
    counts = review.setdefault("counts", {})
    counts["omissions_restored"] = int(counts.get("omissions_restored", 0)) + len(restored)
    counts["unresolved_spans"] = len(unresolved)
    decisions = review.setdefault("decisions", [])
    existing_ids = {
        item.get("candidate_id")
        for item in decisions
        if item.get("type") == "spoken_heading_omission_restored"
    }
    for item in restored:
        if item["candidate_id"] in existing_ids:
            continue
        decisions.append(
            {
                "type": "spoken_heading_omission_restored",
                "candidate_id": item["candidate_id"],
                "timestamp_seconds": [
                    item["gap_start_seconds"],
                    item["gap_end_seconds"],
                ],
                "before": None,
                "after": item["heading"],
                "category": "omission_restored",
                "reason": (
                    "The spoken news heading occupied an ASR segment gap and was absent "
                    "from raw, clean and corrected text. Two local short-window decodes "
                    "agreed, so it was restored only in the corrected layer."
                ),
                "evidence": str(coverage_path.resolve()),
                "reviewer": "Codex review-podcast-verbatim-transcript",
            }
        )
    validation = review.setdefault("validation", {})
    validation.update(
        {
            "spoken_heading_policy_version": POLICY_VERSION,
            "spoken_heading_candidate_count": len(episode_results),
            "spoken_heading_candidates_resolved": len(episode_results) - len(unresolved),
            "spoken_heading_transition_coverage_complete": not unresolved,
            "spoken_heading_text_review_complete": not text_review_pending,
            "spoken_headings_marked": not unresolved and not text_review_pending,
        }
    )
    atomic_write_json(review_path, review, managed_root=managed_root)
