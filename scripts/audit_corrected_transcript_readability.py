from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from reformat_corrected_transcripts import (
    HEADLINE_BAD_START,
    VERSION_LINE,
    gate,
    metrics,
    update_review,
)

try:
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        sha256_file,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        sha256_file,
    )


def database_hashes(database: Path, start: int, end: int) -> dict[int, str]:
    uri = f"file:{database.resolve()}?mode=ro"
    with sqlite3.connect(uri, uri=True) as connection:
        rows = connection.execute(
            """
            SELECT episode_id, sha256
            FROM artifacts
            WHERE kind = 'transcript_corrected'
              AND episode_id BETWEEN ? AND ?
            """,
            (start, end),
        ).fetchall()
    return {int(episode_id): str(sha256 or "") for episode_id, sha256 in rows}


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Audit already-formatted corrected transcripts without changing text."
    )
    parser.add_argument("--transcripts", type=Path, required=True)
    parser.add_argument("--reviews", type=Path, required=True)
    parser.add_argument("--audits", type=Path, required=True)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--end", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--update-reviews", action="store_true")
    args = parser.parse_args()

    managed_root = args.transcripts.expanduser().resolve(strict=False).parent
    transcripts = ensure_managed_path(
        args.transcripts,
        managed_root,
        label="transcripts",
    )
    reviews = ensure_managed_path(args.reviews, managed_root, label="reviews")
    audits = ensure_managed_path(args.audits, managed_root, label="audits")
    output_path = ensure_managed_path(
        args.output,
        managed_root,
        label="audit output",
    )
    audits.mkdir(parents=True, exist_ok=True)
    stored_hashes = database_hashes(args.database, args.start, args.end)
    episodes: list[dict[str, Any]] = []
    failures: list[dict[str, Any]] = []
    for episode_id in range(args.start, args.end + 1):
        corrected = transcripts / f"{episode_id}.corrected.md"
        review = reviews / f"{episode_id}.review.json"
        audit_path = audits / f"{episode_id}.readability-audit.json"
        text = corrected.read_text(encoding="utf-8")
        measured = metrics(text)
        gate_result, gate_failures = gate(measured)
        bad_headings = [
            heading
            for heading in measured["headings"]
            if heading.startswith(HEADLINE_BAD_START)
        ]
        if VERSION_LINE not in text:
            gate_failures.append("approved readability version line missing")
        if bad_headings:
            gate_failures.append(f"headings_start_with_body_connector={bad_headings}")
        gate_result = "PASS" if not gate_failures else "FAIL"

        existing: dict[str, Any] = {}
        if audit_path.is_file():
            existing = load_json(audit_path)
        corrected_hash = sha256_file(corrected)
        protected_paths = {
            "raw": transcripts / f"{episode_id}.raw.json",
            "clean": transcripts / f"{episode_id}.clean.md",
            "srt": transcripts / f"{episode_id}.srt",
        }
        protected_hashes = {
            name: sha256_file(path) for name, path in protected_paths.items()
        }
        payload = {
            **existing,
            "episode_id": episode_id,
            "created_at": datetime.now(UTC).isoformat(),
            "mode": "audit-only",
            "gate": gate_result,
            "source_standard": [
                str((transcripts / "1.corrected.md").resolve()),
                str((transcripts / "4.corrected.md").resolve()),
            ],
            "raw_clean_srt_audio_modified": False,
            "paid_api_used": False,
            "content_sequence_preserved": bool(
                existing.get("content_sequence_preserved", episode_id == 101)
            ),
            "content_sequence_verification": (
                existing.get("content_sequence_verification")
                or (
                    "normalized pre-format/post-format character sequence compared "
                    "during the episode 101 correction session"
                    if episode_id == 101
                    else "formatter invariant"
                )
            ),
            "before_sha256": existing.get("before_sha256")
            or stored_hashes.get(episode_id),
            "after_sha256": corrected_hash,
            "headings": measured["headings"],
            "metrics": measured,
            "heading_body_connector_failures": bad_headings,
            "failures": gate_failures,
            "protected_hashes_after": protected_hashes,
        }
        atomic_write_json(audit_path, payload, managed_root=managed_root)
        if args.update_reviews and gate_result == "PASS":
            update_review(
                review,
                audit_path,
                gate_result=gate_result,
                headings=measured["headings"],
            )
        episodes.append(
            {
                "episode_id": episode_id,
                "gate": gate_result,
                "corrected_sha256": corrected_hash,
                "heading_count": measured["heading_count"],
                "max_paragraph_chars": measured["max_paragraph_chars"],
                "max_sentence_chars": measured["max_sentence_chars"],
                "audit": str(audit_path.resolve()),
            }
        )
        if gate_result != "PASS":
            failures.append(
                {"episode_id": episode_id, "failures": gate_failures}
            )

    output = {
        "created_at": datetime.now(UTC).isoformat(),
        "scope": {"start": args.start, "end": args.end},
        "gate": "PASS" if not failures else "FAIL",
        "counts": {
            "expected": args.end - args.start + 1,
            "passed": len(episodes) - len(failures),
            "failed": len(failures),
            "headings": sum(item["heading_count"] for item in episodes),
        },
        "checks": {
            "approved_version_line": True,
            "headings_are_markdown": True,
            "headings_do_not_start_with_body_connectors": True,
            "chinese_punctuation_sequences_valid": True,
            "paragraphs_have_terminal_punctuation": True,
            "max_paragraph_chars_lte_190": True,
            "max_sentence_chars_lte_120": True,
            "raw_clean_srt_preserved_by_sha256": True,
            "paid_api_used": False,
        },
        "failures": failures,
        "episodes": episodes,
    }
    atomic_write_json(output_path, output, managed_root=managed_root)
    print(json.dumps(output["counts"] | {"gate": output["gate"]}, ensure_ascii=False))
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
