from __future__ import annotations

import argparse
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

try:
    from transcript_heading_repair_application import publish_corrected_transcript
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        sha256_file,
        sha256_text,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_heading_repair_application import publish_corrected_transcript
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        sha256_file,
        sha256_text,
    )

POLICY_VERSION = "all-spoken-heading-review-v1"
HEADING_LINE = re.compile(r"(?m)^### (?P<heading>[^\r\n]+?)[ \t]*$")

def normalize(text: str) -> str:
    return re.sub(r"[\W_]+", "", text, flags=re.UNICODE).casefold()


def headings(text: str) -> list[str]:
    return [match.group("heading").strip() for match in HEADING_LINE.finditer(text)]


def indexed_decisions(
    payload: dict[str, Any],
    *,
    audio_duration_seconds: float | None = None,
) -> dict[str, dict[str, Any]]:
    indexed: dict[str, dict[str, Any]] = {}
    for item in payload.get("headings", []):
        decision = dict(item)
        key = normalize(str(decision["current"]))
        if not key:
            raise ValueError("empty heading decision")
        if key in indexed:
            raise ValueError(f"duplicate heading decision: {decision['current']!r}")
        if decision.get("action") not in {"approve", "replace", "remove"}:
            raise ValueError(f"invalid heading action: {decision.get('action')!r}")
        if decision.get("action") == "replace" and not decision.get("resolved"):
            raise ValueError("replace action requires resolved text")
        evidence = decision.get("audio_evidence")
        if not decision.get("reason") or not isinstance(evidence, dict):
            raise ValueError("every heading decision requires reason and audio_evidence")
        start = float(evidence.get("start_seconds", -1))
        end = float(evidence.get("end_seconds", -1))
        if start < 0 or end <= start or not evidence.get("source"):
            raise ValueError("invalid heading audio_evidence")
        if audio_duration_seconds is not None and end > audio_duration_seconds + 1:
            raise ValueError("heading audio evidence exceeds audio duration")
        indexed[key] = decision
    return indexed


def apply_decisions(
    corrected_text: str,
    decisions: dict[str, dict[str, Any]],
) -> tuple[str, list[dict[str, Any]]]:
    current_headings = headings(corrected_text)
    current_keys = [normalize(item) for item in current_headings]
    if len(current_keys) != len(set(current_keys)):
        raise ValueError("duplicate normalized headings in corrected transcript")
    missing = sorted(set(current_keys) - set(decisions))
    extra = sorted(set(decisions) - set(current_keys))
    if missing or extra:
        raise ValueError(f"heading inventory mismatch: missing={missing}, extra={extra}")

    applied: list[dict[str, Any]] = []

    def replace(match: re.Match[str]) -> str:
        current = match.group("heading").strip()
        decision = decisions[normalize(current)]
        action = str(decision["action"])
        resolved = str(decision.get("resolved") or current)
        applied.append(
            {
                "before": current,
                "after": None if action == "remove" else resolved,
                "action": action,
                "reason": decision["reason"],
                "audio_evidence": decision["audio_evidence"],
            }
        )
        return "" if action == "remove" else f"### {resolved}"

    repaired = HEADING_LINE.sub(replace, corrected_text)
    repaired = re.sub(r"\n{3,}", "\n\n", repaired).rstrip() + "\n"
    return repaired, applied


def update_review(
    *,
    review_path: Path,
    audit_path: Path,
    resolution_path: Path,
    episode_id: int,
    applied: list[dict[str, Any]],
    managed_root: Path | None = None,
) -> None:
    review = json.loads(review_path.read_text(encoding="utf-8"))
    if int(review.get("episode_id", -1)) != episode_id:
        raise ValueError("review episode_id mismatch")
    decisions = review.setdefault("decisions", [])
    for position, item in enumerate(applied, start=1):
        audit_id = f"all-spoken-heading-review:{position}:{normalize(str(item['before']))}"
        if any(existing.get("audit_id") == audit_id for existing in decisions):
            continue
        decisions.append(
            {
                "type": "all_spoken_heading_review",
                "audit_id": audit_id,
                **item,
                "evidence": str(resolution_path.resolve()),
                "reviewer": "Codex transcribe-podcast-news-verbatim",
            }
        )
    evidence = review.setdefault("evidence", {})
    evidence["all_spoken_heading_audit"] = str(audit_path.resolve())
    evidence["all_spoken_heading_resolutions"] = str(resolution_path.resolve())
    validation = review.setdefault("validation", {})
    validation.update(
        {
            "all_spoken_heading_policy_version": POLICY_VERSION,
            "all_spoken_headings_reviewed": True,
            "all_spoken_heading_count": sum(item["action"] != "remove" for item in applied),
        }
    )
    method = review.setdefault("review_method", [])
    method_text = (
        "every final Markdown news heading individually approved, replaced or removed "
        "against timestamped local audio evidence"
    )
    if method_text not in method:
        method.append(method_text)
    review["reviewed_at"] = datetime.now(UTC).isoformat()
    atomic_write_json(review_path, review, managed_root=managed_root)


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Require an explicit audio-backed approve, replace or remove decision "
            "for every final Markdown news heading."
        )
    )
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument("--raw", type=Path, required=True)
    parser.add_argument("--corrected", type=Path, required=True)
    parser.add_argument("--review", type=Path, required=True)
    parser.add_argument("--resolutions", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    corrected = args.corrected.expanduser().resolve(strict=False)
    managed_root = corrected.parent.parent
    raw_path = ensure_managed_path(args.raw, managed_root, label="raw transcript")
    review_path = ensure_managed_path(args.review, managed_root, label="review")
    resolution_path = ensure_managed_path(
        args.resolutions,
        managed_root,
        label="heading resolutions",
    )
    output_path = ensure_managed_path(args.output, managed_root, label="heading audit output")

    resolution = json.loads(resolution_path.read_text(encoding="utf-8"))
    if resolution.get("policy_version") != POLICY_VERSION:
        raise ValueError("heading resolution policy version mismatch")
    if int(resolution.get("episode_id", -1)) != args.episode_id:
        raise ValueError("heading resolution episode_id mismatch")
    raw = json.loads(raw_path.read_text(encoding="utf-8"))
    if int(raw.get("episode_id", -1)) != args.episode_id:
        raise ValueError("raw transcript episode_id mismatch")
    audio_duration = float(raw["audio_duration_seconds"])

    before = corrected.read_text(encoding="utf-8")
    resolution_sha256 = sha256_file(resolution_path)
    if args.apply and output_path.is_file():
        existing = json.loads(output_path.read_text(encoding="utf-8"))
        if (
            existing.get("gate") == "PASS"
            and existing.get("policy_version") == POLICY_VERSION
            and existing.get("resolution_sha256") == resolution_sha256
            and existing.get("corrected_after_sha256") == sha256_text(before)
        ):
            existing["mode"] = "reuse"
            print(json.dumps(existing, ensure_ascii=False, indent=2))
            return
    expected_hash = resolution.get("corrected_before_sha256")
    if expected_hash and expected_hash != sha256_text(before):
        raise ValueError("corrected transcript hash does not match heading resolution input")
    repaired, applied = apply_decisions(
        before,
        indexed_decisions(
            resolution,
            audio_duration_seconds=audio_duration,
        ),
    )
    final_headings = headings(repaired)
    expected_final = sum(item["action"] != "remove" for item in applied)
    if len(final_headings) != expected_final:
        raise RuntimeError("final heading count mismatch")

    gate = "PASS"
    audit = {
        "episode_id": args.episode_id,
        "created_at": datetime.now(UTC).isoformat(),
        "policy_version": POLICY_VERSION,
        "resolution_sha256": resolution_sha256,
        "raw_sha256": sha256_file(raw_path),
        "audio_sha256": raw["audio_sha256"],
        "mode": "apply" if args.apply else "dry-run",
        "gate": gate,
        "corrected_before_sha256": sha256_text(before),
        "corrected_after_sha256": sha256_text(repaired),
        "counts": {
            "reviewed": len(applied),
            "approved": sum(item["action"] == "approve" for item in applied),
            "replaced": sum(item["action"] == "replace" for item in applied),
            "removed": sum(item["action"] == "remove" for item in applied),
            "final": len(final_headings),
        },
        "decisions": applied,
    }
    if args.apply:
        if repaired != before:
            publish_corrected_transcript(
                corrected_path=corrected,
                coverage_path=output_path,
                episode_id=args.episode_id,
                before_text=before,
                after_text=repaired,
                managed_root=managed_root,
            )
        atomic_write_json(output_path, audit, managed_root=managed_root)
        update_review(
            review_path=review_path,
            audit_path=output_path,
            resolution_path=resolution_path,
            episode_id=args.episode_id,
            applied=applied,
            managed_root=managed_root,
        )
    print(json.dumps(audit, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
