from __future__ import annotations

import argparse
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from repair_spoken_heading_omissions import POLICY_VERSION as COVERAGE_POLICY_VERSION
from repair_spoken_heading_omissions import normalize_for_comparison, result_counts

try:
    from transcript_heading_repair_application import publish_corrected_transcript
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        protected_hashes,
        sha256_text,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_heading_repair_application import publish_corrected_transcript
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        protected_hashes,
        sha256_text,
    )

POLICY_VERSION = "spoken-heading-text-review-v1"
HEADING_LINE = re.compile(r"(?m)^### (?P<heading>.+?)\s*$")
APPROVED_STATUSES = {"approved", "replaced"}


def resolution_key(episode_id: int, candidate_id: str) -> str:
    return f"{episode_id}:{candidate_id}"


def indexed_resolutions(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    indexed: dict[str, dict[str, Any]] = {}
    for action in ("approved", "replacements", "removals"):
        for item in payload.get(action, []):
            entry = dict(item)
            entry["action"] = action
            key = resolution_key(int(entry["episode_id"]), str(entry["candidate_id"]))
            if key in indexed:
                raise ValueError(f"duplicate resolution: {key}")
            indexed[key] = entry
    return indexed


def find_heading_match(text: str, expected: str) -> re.Match[str] | None:
    expected_key = normalize_for_comparison(expected)
    return next(
        (
            match
            for match in HEADING_LINE.finditer(text)
            if normalize_for_comparison(match.group("heading")) == expected_key
        ),
        None,
    )


def replace_heading(text: str, before: str, after: str) -> tuple[str, bool]:
    match = find_heading_match(text, before)
    if match is None:
        if find_heading_match(text, after) is not None:
            return text, False
        raise ValueError(f"heading not found for replacement: {before!r}")
    return f"{text[:match.start()]}### {after}{text[match.end():]}", True


def remove_heading(text: str, heading: str) -> tuple[str, bool]:
    match = find_heading_match(text, heading)
    if match is None:
        return text, False
    start = match.start()
    end = match.end()
    if start >= 2 and text[start - 2 : start] == "\n\n":
        start -= 2
    elif end + 2 <= len(text) and text[end : end + 2] == "\n\n":
        end += 2
    repaired = f"{text[:start].rstrip()}\n\n{text[end:].lstrip()}"
    return repaired.rstrip() + "\n", True


def candidate_requires_resolution(item: dict[str, Any]) -> bool:
    status = (item.get("heading_text_review") or {}).get("status")
    return item.get("decision") == "restored" or status in {
        "approved",
        "replaced",
        "rejected_as_heading",
    }


def reviewed_report_gate(results: list[dict[str, Any]]) -> str:
    counts = result_counts(results)
    if counts["unresolved"]:
        return "NEEDS_AUDIO_REVIEW"
    pending = [
        item
        for item in results
        if item.get("decision") == "restored"
        and (item.get("heading_text_review") or {}).get("status")
        not in APPROVED_STATUSES
    ]
    return "NEEDS_HEADING_TEXT_REVIEW" if pending else "PASS"


def update_review_json(
    *,
    review_path: Path,
    coverage_path: Path,
    resolution_path: Path,
    results: list[dict[str, Any]],
    applied: list[dict[str, Any]],
    managed_root: Path | None = None,
) -> None:
    review = load_json(review_path)
    decisions = review.setdefault("decisions", [])
    counts = review.setdefault("counts", {})
    newly_recorded = 0
    removed = 0
    for item in applied:
        candidate_id = str(item["candidate_id"])
        audit_id = f"spoken-heading-text-review:{candidate_id}"
        if any(decision.get("audit_id") == audit_id for decision in decisions):
            continue
        action = str(item["action"])
        before = item.get("before")
        after = item.get("after")
        for decision in decisions:
            if (
                decision.get("type") == "spoken_heading_omission_restored"
                and decision.get("candidate_id") == candidate_id
            ):
                decision["heading_before_text_review"] = before
                if action == "removals":
                    decision["superseded"] = True
                    decision["superseded_reason"] = item["reason"]
                else:
                    decision["after"] = after
                    decision["heading_text_reviewed"] = True
        decisions.append(
            {
                "type": "spoken_heading_text_review",
                "audit_id": audit_id,
                "candidate_id": candidate_id,
                "before": before,
                "after": after,
                "category": (
                    "false_heading_removed"
                    if action == "removals"
                    else "heading_text_verified"
                ),
                "reason": item["reason"],
                "evidence": str(resolution_path.resolve()),
                "reviewer": "Codex review-podcast-verbatim-transcript",
            }
        )
        newly_recorded += action == "replacements"
        removed += action == "removals"

    counts["controlled_correction_occurrences"] = int(
        counts.get("controlled_correction_occurrences", 0)
    ) + newly_recorded
    counts["omissions_restored"] = max(
        0,
        int(counts.get("omissions_restored", 0)) - removed,
    )
    counts["unresolved_spans"] = sum(
        item.get("decision") == "needs_audio_review" for item in results
    )
    evidence = review.setdefault("evidence", {})
    evidence["spoken_heading_coverage_audit"] = str(coverage_path.resolve())
    evidence["spoken_heading_text_resolutions"] = str(resolution_path.resolve())
    method = review.setdefault("review_method", [])
    method_text = (
        "every locally restored spoken heading received a second text review against "
        "short-window audio decodes and the following corrected news body"
    )
    if method_text not in method:
        method.append(method_text)
    validation = review.setdefault("validation", {})
    complete = all(
        item.get("decision") != "restored"
        or (item.get("heading_text_review") or {}).get("status") in APPROVED_STATUSES
        for item in results
    )
    transition_complete = validation.get(
        "spoken_heading_transition_coverage_complete"
    ) is True
    validation.update(
        {
            "spoken_heading_policy_version": COVERAGE_POLICY_VERSION,
            "heading_text_review_policy_version": POLICY_VERSION,
            "spoken_heading_text_review_complete": complete,
            "spoken_headings_marked": complete and transition_complete,
        }
    )
    if counts["unresolved_spans"]:
        review["gate"] = "NEEDS_AUDIO_REVIEW"
    elif not complete:
        review["gate"] = "NEEDS_HEADING_TEXT_REVIEW"
    else:
        review["gate"] = "PASS"
    review["reviewed_at"] = datetime.now(UTC).isoformat()
    atomic_write_json(review_path, review, managed_root=managed_root)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Apply the mandatory second text review for locally restored spoken "
            "headings, preserving raw, clean, SRT and audio artifacts."
        )
    )
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--end", type=int, required=True)
    parser.add_argument("--transcripts", type=Path, default=Path("data/transcripts"))
    parser.add_argument(
        "--reviews",
        type=Path,
        default=Path("data/reports/transcript-reviews"),
    )
    parser.add_argument(
        "--coverage",
        type=Path,
        default=Path("data/reports/transcript-heading-coverage"),
    )
    parser.add_argument("--resolutions", type=Path, required=True)
    args = parser.parse_args()

    transcripts = args.transcripts.expanduser().resolve(strict=False)
    managed_root = transcripts.parent
    reviews = ensure_managed_path(args.reviews, managed_root, label="reviews")
    coverage = ensure_managed_path(args.coverage, managed_root, label="coverage")
    resolution_path = ensure_managed_path(
        args.resolutions,
        managed_root,
        label="heading text resolutions",
    )

    resolution_payload = load_json(resolution_path)
    if resolution_payload.get("policy_version") != POLICY_VERSION:
        raise ValueError("resolution policy version mismatch")
    resolutions = indexed_resolutions(resolution_payload)
    used_resolutions: set[str] = set()
    summary_items = []

    for episode_id in range(args.start, args.end + 1):
        coverage_path = coverage / f"{episode_id}.heading-coverage.json"
        corrected_path = transcripts / f"{episode_id}.corrected.md"
        review_path = reviews / f"{episode_id}.review.json"
        report = load_json(coverage_path)
        if report.get("policy_version") != COVERAGE_POLICY_VERSION:
            raise ValueError(f"episode {episode_id}: coverage policy version mismatch")
        audio_path = ensure_managed_path(
            Path(str(report["audio_path"])),
            managed_root,
            label="audio",
        )
        protected_before = protected_hashes(
            episode_id=episode_id,
            transcripts=transcripts,
            audio_path=audio_path,
            managed_root=managed_root,
        )
        corrected_before = corrected_path.read_text(encoding="utf-8")
        corrected_after = corrected_before
        applied = []
        candidates = list(report.get("candidates") or [])
        candidate_resolution_keys = {
            resolution_key(episode_id, str(candidate["candidate_id"]))
            for candidate in candidates
            if candidate_requires_resolution(candidate)
        }
        missing = sorted(candidate_resolution_keys - set(resolutions))
        if missing:
            raise ValueError(f"missing heading text resolutions: {missing}")
        if (
            report.get("heading_text_review_policy_version") == POLICY_VERSION
            and report.get("heading_text_resolution_file")
            == str(resolution_path)
            and report.get("gate") == "PASS"
            and report.get("corrected_after_sha256") == sha256_text(corrected_before)
            and report.get("protected_hashes_after") == protected_before
            and all(
                candidate.get("decision") != "restored"
                or (candidate.get("heading_text_review") or {}).get("status")
                in APPROVED_STATUSES
                for candidate in candidates
            )
        ):
            used_resolutions.update(candidate_resolution_keys)
            summary_items.append(
                {
                    "episode_id": episode_id,
                    "gate": "PASS",
                    "reviewed_candidates": len(candidate_resolution_keys),
                    "coverage_counts": report["counts"],
                    "mode": "reuse",
                }
            )
            continue
        for candidate in candidates:
            if not candidate_requires_resolution(candidate):
                continue
            candidate_id = str(candidate["candidate_id"])
            key = resolution_key(episode_id, candidate_id)
            resolution = resolutions.get(key)
            if resolution is None:
                raise ValueError(f"missing heading text resolution: {key}")
            used_resolutions.add(key)
            action = str(resolution["action"])
            original = str(
                candidate.get("heading_before_text_review")
                or candidate.get("heading")
                or ""
            )
            expected = str(resolution.get("expected") or original)
            if normalize_for_comparison(original) != normalize_for_comparison(expected):
                raise ValueError(
                    f"{key}: resolution expected {expected!r}, report has {original!r}"
                )
            reason = str(resolution["reason"])
            if action == "approved":
                resolved = str(resolution.get("resolved") or candidate.get("heading") or "")
                candidate["heading"] = resolved
                candidate["heading_text_review"] = {
                    "status": "approved",
                    "reason": reason,
                    "reviewer": resolution_payload["reviewer"],
                }
                after = resolved
            elif action == "replacements":
                resolved = str(resolution["resolved"])
                corrected_after, _changed = replace_heading(
                    corrected_after,
                    original,
                    resolved,
                )
                candidate["heading_before_text_review"] = original
                candidate["heading"] = resolved
                candidate["heading_text_review"] = {
                    "status": "replaced",
                    "reason": reason,
                    "reviewer": resolution_payload["reviewer"],
                }
                after = resolved
            elif action == "removals":
                corrected_after, _changed = remove_heading(corrected_after, original)
                candidate["heading_before_text_review"] = original
                candidate["heading"] = None
                candidate["decision"] = "no_spoken_heading"
                candidate["heading_text_review"] = {
                    "status": "rejected_as_heading",
                    "reason": reason,
                    "reviewer": resolution_payload["reviewer"],
                }
                after = None
            else:
                raise ValueError(f"{key}: unsupported action {action!r}")
            applied.append(
                {
                    "candidate_id": candidate_id,
                    "action": action,
                    "before": original,
                    "after": after,
                    "reason": reason,
                }
            )

        if corrected_after != corrected_before:
            publish_corrected_transcript(
                corrected_path=corrected_path,
                coverage_path=coverage_path,
                episode_id=episode_id,
                before_text=corrected_before,
                after_text=corrected_after,
                backup_dir_name="before-text-review",
                managed_root=managed_root,
            )

        protected_after = protected_hashes(
            episode_id=episode_id,
            transcripts=transcripts,
            audio_path=audio_path,
            managed_root=managed_root,
        )
        if protected_before != protected_after:
            raise RuntimeError(f"episode {episode_id}: protected artifact changed")
        report["heading_text_review_policy_version"] = POLICY_VERSION
        report["heading_text_reviewed_at"] = datetime.now(UTC).isoformat()
        report["heading_text_resolution_file"] = str(resolution_path)
        report["candidates"] = candidates
        report["counts"] = result_counts(candidates)
        report["gate"] = reviewed_report_gate(candidates)
        report["mode"] = "heading-text-review"
        report["corrected_after_sha256"] = sha256_text(corrected_after)
        report["protected_hashes_after"] = protected_after
        atomic_write_json(coverage_path, report, managed_root=managed_root)
        update_review_json(
            review_path=review_path,
            coverage_path=coverage_path,
            resolution_path=resolution_path,
            results=candidates,
            applied=applied,
            managed_root=managed_root,
        )
        summary_items.append(
            {
                "episode_id": episode_id,
                "gate": report["gate"],
                "reviewed_candidates": len(applied),
                "coverage_counts": report["counts"],
            }
        )

    unused = sorted(set(resolutions) - used_resolutions)
    if unused:
        raise ValueError(f"unused heading text resolutions: {unused}")
    failures = [item for item in summary_items if item["gate"] != "PASS"]
    summary = {
        "created_at": datetime.now(UTC).isoformat(),
        "policy_version": POLICY_VERSION,
        "scope": {"start": args.start, "end": args.end},
        "gate": "PASS" if not failures else "FAIL",
        "counts": {
            "episodes": len(summary_items),
            "reviewed_candidates": sum(
                item["reviewed_candidates"] for item in summary_items
            ),
            "approved": len(resolution_payload.get("approved", [])),
            "replaced": len(resolution_payload.get("replacements", [])),
            "removed": len(resolution_payload.get("removals", [])),
            "failures": len(failures),
        },
        "final_coverage_counts": {
            name: sum(
                int(item["coverage_counts"].get(name, 0)) for item in summary_items
            )
            for name in (
                "candidates",
                "covered_existing",
                "no_spoken_heading",
                "restored",
                "unresolved",
                "heading_text_review_pending",
            )
        },
        "failures": failures,
        "episodes": summary_items,
    }
    output = coverage / "batch-heading-text-review-summary.json"
    atomic_write_json(output, summary, managed_root=managed_root)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
