"""Atomic publication for validated corrected-transcript plans."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .detector import sha256_file, snapshot_hashes, validate_managed_path
from .planner import ReformatPlan


def atomic_write_text(path: Path, text: str, *, managed_root: Path) -> None:
    target = validate_managed_path(managed_root, path)
    target.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        dir=target.parent,
        prefix=f".{target.name}.",
        suffix=".tmp",
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def update_review(
    review_path: Path,
    audit_path: Path,
    *,
    gate_result: str,
    headings: list[str],
    managed_root: Path | None = None,
) -> None:
    review_root = managed_root or review_path.parent
    review_path = validate_managed_path(review_root, review_path)
    payload = json.loads(review_path.read_text(encoding="utf-8"))
    evidence = payload.setdefault("evidence", {})
    evidence["readability_audit"] = str(audit_path.resolve())
    validation = payload.setdefault("validation", {})
    heading_coverage_complete = (
        validation.get("spoken_heading_transition_coverage_complete") is True
    )
    heading_text_review_complete = validation.get("spoken_heading_text_review_complete") is True
    validation.update(
        {
            "readability_gate_pass": gate_result == "PASS",
            "spoken_headings_marked": (
                bool(headings) and heading_coverage_complete and heading_text_review_complete
            ),
            "content_sequence_preserved_during_formatting": True,
        }
    )
    method = payload.setdefault("review_method", [])
    readability_method = (
        "episode 1 and approved episode 4 readability gate: exact spoken headings, "
        "Chinese punctuation and bounded paragraphs without lexical rewriting"
    )
    if readability_method not in method:
        method.append(readability_method)
    payload["reviewed_at"] = datetime.now(UTC).isoformat()
    atomic_write_text(
        review_path,
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        managed_root=review_root,
    )


def apply_reformat_plan(plan: ReformatPlan) -> dict[str, Any]:
    if plan.idempotent_no_change:
        return dict(plan.payload)

    paths = plan.paths
    if not paths.backup.exists():
        atomic_write_text(
            paths.backup,
            plan.before_text,
            managed_root=paths.audits_root,
        )
    payload = dict(plan.payload)
    payload["rollback_backup"] = str(paths.backup.resolve())
    payload["rollback_backup_sha256"] = sha256_file(paths.backup)
    atomic_write_text(
        paths.corrected,
        plan.after_text,
        managed_root=paths.transcripts_root,
    )
    protected_hashes_after = snapshot_hashes(paths.protected)
    if plan.protected_hashes_before != protected_hashes_after:
        raise RuntimeError(f"episode {plan.episode_id}: protected artifact changed")
    payload["protected_hashes_after"] = protected_hashes_after
    atomic_write_text(
        paths.audit,
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        managed_root=paths.audits_root,
    )
    update_review(
        paths.review,
        paths.audit,
        gate_result=str(payload["gate"]),
        headings=list(payload["headings"]),
        managed_root=paths.reviews_root,
    )
    return payload
