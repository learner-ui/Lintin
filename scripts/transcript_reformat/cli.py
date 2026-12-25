"""Compatibility-preserving command line orchestration."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .apply import apply_reformat_plan, atomic_write_text, update_review
from .planner import build_reformat_plan

__all__ = ["build_parser", "main", "process_episode", "update_review"]


def process_episode(
    episode_id: int,
    transcripts: Path,
    reviews: Path,
    audits: Path,
    *,
    apply: bool,
    from_original_backup: bool,
) -> dict[str, Any]:
    plan = build_reformat_plan(
        episode_id,
        transcripts,
        reviews,
        audits,
        apply=apply,
        from_original_backup=from_original_backup,
    )
    return apply_reformat_plan(plan) if apply else dict(plan.payload)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Reformat corrected transcripts to the approved human-sample readability "
            "standard while enforcing an unchanged lexical content sequence."
        )
    )
    parser.add_argument("--transcripts", type=Path, required=True)
    parser.add_argument("--reviews", type=Path, required=True)
    parser.add_argument("--audits", type=Path, required=True)
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--end", type=int, required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument(
        "--from-original-backups",
        action="store_true",
        help="Rebuild from the preserved pre-format corrected transcripts.",
    )
    parser.add_argument("--summary", type=Path)
    return parser


def main() -> None:
    args = build_parser().parse_args()
    results = []
    failures = []
    for episode_id in range(args.start, args.end + 1):
        try:
            results.append(
                process_episode(
                    episode_id,
                    args.transcripts.resolve(),
                    args.reviews.resolve(),
                    args.audits.resolve(),
                    apply=args.apply,
                    from_original_backup=args.from_original_backups,
                )
            )
        except Exception as exc:  # noqa: BLE001 - preserve per-episode batch evidence
            failures.append({"episode_id": episode_id, "error": str(exc)})

    summary = {
        "created_at": datetime.now(UTC).isoformat(),
        "mode": "apply" if args.apply else "dry-run",
        "scope": {"start": args.start, "end": args.end},
        "gate": "PASS" if not failures else "FAIL",
        "counts": {
            "expected": args.end - args.start + 1,
            "passed": len(results),
            "failed": len(failures),
            "headings": sum(len(item["headings"]) for item in results),
        },
        "failures": failures,
        "episodes": results,
    }
    if args.summary:
        summary_root = args.summary.expanduser().resolve().parent
        atomic_write_text(
            args.summary,
            json.dumps(summary, ensure_ascii=False, indent=2) + "\n",
            managed_root=summary_root,
        )
    print(json.dumps(summary["counts"] | {"gate": summary["gate"]}, ensure_ascii=False))
    if failures:
        raise SystemExit(1)
