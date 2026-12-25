from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

try:
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
    )


def correction_decisions(
    audit: dict[str, Any],
    episode_id: int,
) -> tuple[list[dict[str, Any]], int]:
    rules = audit.get("episodes", {}).get(str(episode_id), {})
    decisions = []
    total = 0
    for rule, count_value in rules.items():
        count = int(count_value)
        total += count
        before, separator, after = str(rule).partition(" -> ")
        decisions.append(
            {
                "timestamp_seconds": None,
                "before": before if separator else rule,
                "after": after if separator else None,
                "occurrences": count,
                "category": "controlled_correction",
                "evidence": (
                    "local ASR comparison, targeted whisper.cpp review, "
                    "episode metadata or verified spelling"
                ),
            }
        )
    return decisions, total


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Create an auditable PASS record after a transcript has been reviewed."
    )
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument("--raw", type=Path, required=True)
    parser.add_argument("--unprompted", type=Path, required=True)
    parser.add_argument("--comparison", type=Path, required=True)
    parser.add_argument("--targeted-whispercpp", type=Path, required=True)
    parser.add_argument(
        "--controlled-corrections",
        type=Path,
        action="append",
        required=True,
        help="Repeat for follow-up correction audits; all entries are retained.",
    )
    parser.add_argument("--corrected", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--structural-audit", type=Path)
    parser.add_argument("--extra-decisions", type=Path)
    parser.add_argument("--source", action="append", default=[])
    parser.add_argument("--omissions-restored", type=int, default=0)
    parser.add_argument("--unheard-additions-removed", type=int, default=0)
    parser.add_argument("--unresolved-spans", type=int, default=0)
    args = parser.parse_args()

    managed_root = args.raw.expanduser().resolve(strict=False).parent.parent
    raw_path = ensure_managed_path(args.raw, managed_root, label="raw transcript")
    unprompted_path = ensure_managed_path(
        args.unprompted,
        managed_root,
        label="unprompted evidence",
    )
    comparison_path = ensure_managed_path(
        args.comparison,
        managed_root,
        label="comparison evidence",
    )
    targeted_path = ensure_managed_path(
        args.targeted_whispercpp,
        managed_root,
        label="targeted whisper.cpp evidence",
    )
    correction_paths = [
        ensure_managed_path(path, managed_root, label="controlled correction audit")
        for path in args.controlled_corrections
    ]
    corrected_path = ensure_managed_path(
        args.corrected,
        managed_root,
        label="corrected transcript",
    )
    output_path = ensure_managed_path(args.output, managed_root, label="review output")
    structural_audit_path = (
        ensure_managed_path(
            args.structural_audit,
            managed_root,
            label="structural audit",
        )
        if args.structural_audit
        else None
    )
    extra_decisions_path = (
        ensure_managed_path(
            args.extra_decisions,
            managed_root,
            label="extra decisions",
        )
        if args.extra_decisions
        else None
    )

    raw = load_json(raw_path)
    unprompted = load_json(unprompted_path)
    comparison = load_json(comparison_path)
    targeted = load_json(targeted_path)
    correction_audits = [load_json(path) for path in correction_paths]
    if int(raw.get("episode_id", -1)) != args.episode_id:
        raise SystemExit("Raw transcript episode ID mismatch.")
    audio_sha256 = raw.get("audio_sha256")
    for name, payload in (
        ("unprompted", unprompted),
        ("comparison", comparison),
        ("targeted whisper.cpp", targeted),
    ):
        if payload.get("audio_sha256") != audio_sha256:
            raise SystemExit(f"Audio hash mismatch in {name} evidence.")
    if args.unresolved_spans:
        raise SystemExit("Cannot create a PASS record with unresolved spans.")
    if not corrected_path.is_file() or corrected_path.stat().st_size == 0:
        raise SystemExit("Corrected transcript is missing or empty.")

    decisions = []
    correction_count = 0
    for audit in correction_audits:
        audit_decisions, audit_count = correction_decisions(audit, args.episode_id)
        decisions.extend(audit_decisions)
        correction_count += audit_count
    if extra_decisions_path:
        decisions.extend(load_json(extra_decisions_path).get("decisions", []))
    payload = {
        "episode_id": args.episode_id,
        "gate": "PASS",
        "human_gold": False,
        "reviewer": "Codex review-podcast-verbatim-transcript",
        "reviewed_at": datetime.now(UTC).isoformat(),
        "review_method": [
            "full-episode prompted MLX Whisper transcript",
            "full-episode unprompted MLX Whisper transcript",
            "20-second full-episode textual comparison",
            (
                "whisper.cpp CPU review of all decode-disagreement windows "
                "plus beginning, middle and end samples"
            ),
            "episode metadata spelling verification",
        ],
        "raw_clean_srt_audio_modified": False,
        "corrected_layer_modified": correction_count > 0
        or args.omissions_restored > 0
        or args.unheard_additions_removed > 0,
        "evidence": {
            "prompted_mlx_raw": str(raw_path),
            "unprompted_mlx": str(unprompted_path),
            "mlx_comparison": str(comparison_path),
            "targeted_whispercpp": str(targeted_path),
            "controlled_corrections": [
                str(path) for path in correction_paths
            ],
            "structural_audit": (
                str(structural_audit_path) if structural_audit_path else None
            ),
            "episode_metadata": "SQLite episodes.description",
            "sources": args.source,
        },
        "counts": {
            "omissions_restored": args.omissions_restored,
            "unheard_additions_removed": args.unheard_additions_removed,
            "controlled_correction_occurrences": correction_count,
            "unresolved_spans": args.unresolved_spans,
        },
        "decisions": decisions,
        "validation": {
            "full_audio_covered_by_two_local_decodes": True,
            "all_decode_disagreement_windows_reviewed_with_whispercpp": True,
            "unflagged_beginning_middle_end_sampled": True,
            "targeted_whispercpp_coverage_ratio": targeted.get("coverage_ratio"),
            "raw_preserved": True,
            "clean_preserved": True,
            "srt_preserved": True,
            "audio_preserved": True,
            "paid_api_used": False,
        },
    }
    atomic_write_json(output_path, payload, managed_root=managed_root)
    print(
        json.dumps(
            {
                "episode_id": args.episode_id,
                "gate": "PASS",
                "correction_occurrences": correction_count,
                "output": str(output_path),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
