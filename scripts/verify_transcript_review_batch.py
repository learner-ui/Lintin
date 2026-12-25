from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

try:
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        resolve_managed_artifact_path,
        sha256_file,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        resolve_managed_artifact_path,
        sha256_file,
    )

REQUIRED_ARTIFACT_KINDS = (
    "audio",
    "transcript_raw",
    "transcript_clean",
    "transcript_srt",
    "transcript_corrected",
    "transcript_review",
)
REQUIRED_PRESERVATION_FLAGS = (
    "raw_preserved",
    "clean_preserved",
    "srt_preserved",
    "audio_preserved",
)
APPROVED_HEADERS = (
    "多本地解码忠实审校通过稿（非人工金标准）",
    "按人工样本格式复核的多本地解码忠实审校稿（非人工金标准）",
)
SPOKEN_HEADING_POLICY_VERSION = "spoken-heading-transition-coverage-v2"
HEADING_TEXT_REVIEW_POLICY_VERSION = "spoken-heading-text-review-v1"


def add_failure(
    failures: list[dict[str, Any]],
    episode_id: int,
    check: str,
    detail: str,
) -> None:
    failures.append(
        {
            "episode_id": episode_id,
            "check": check,
            "detail": detail,
        }
    )


def artifact_fallback_path(
    *,
    kind: str,
    episode_id: int,
    transcripts: Path,
    reviews: Path,
    stored_path: str,
) -> Path:
    """Return the current-root location for a legacy artifact row."""

    if kind == "audio":
        name = Path(stored_path).name
        return transcripts.parent / "audio" / name
    transcript_suffix = {
        "transcript_raw": ".raw.json",
        "transcript_clean": ".clean.md",
        "transcript_srt": ".srt",
        "transcript_corrected": ".corrected.md",
    }
    suffix = transcript_suffix.get(kind)
    if suffix is not None:
        return transcripts / f"{episode_id}{suffix}"
    if kind == "transcript_review":
        return reviews / f"{episode_id}.review.json"
    raise ValueError(f"unsupported transcript-review artifact kind: {kind}")


def resolve_verification_artifact(
    *,
    kind: str,
    episode_id: int,
    stored_path: str,
    managed_root: Path,
    transcripts: Path,
    reviews: Path,
) -> Path:
    return resolve_managed_artifact_path(
        stored_path,
        managed_root,
        fallback_path=artifact_fallback_path(
            kind=kind,
            episode_id=episode_id,
            transcripts=transcripts,
            reviews=reviews,
            stored_path=stored_path,
        ),
        label=f"{kind} artifact",
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Verify a finalized transcript-review batch and its SQLite artifacts."
    )
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--transcripts", type=Path, required=True)
    parser.add_argument("--reviews", type=Path, required=True)
    parser.add_argument(
        "--heading-coverage",
        type=Path,
        default=Path("data/reports/transcript-heading-coverage"),
    )
    parser.add_argument("--start", type=int, required=True)
    parser.add_argument("--end", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    managed_root = args.transcripts.expanduser().resolve(strict=False).parent
    transcripts = ensure_managed_path(args.transcripts, managed_root, label="transcripts")
    reviews = ensure_managed_path(args.reviews, managed_root, label="reviews")
    heading_coverage = ensure_managed_path(
        args.heading_coverage,
        managed_root,
        label="heading coverage",
    )
    output = ensure_managed_path(args.output, managed_root, label="verification output")

    episode_ids = list(range(args.start, args.end + 1))
    failures: list[dict[str, Any]] = []
    correction_occurrences = 0
    omissions_restored = 0
    unheard_additions_removed = 0

    database_uri = f"file:{args.database.resolve()}?mode=ro"
    with sqlite3.connect(database_uri, uri=True) as connection:
        connection.row_factory = sqlite3.Row
        placeholders = ",".join("?" for _ in episode_ids)
        episode_rows = connection.execute(
            f"""
            SELECT id, episode_key
            FROM episodes
            WHERE id IN ({placeholders})
            ORDER BY id
            """,  # noqa: S608
            episode_ids,
        ).fetchall()
        artifact_rows = connection.execute(
            f"""
            SELECT episode_id, kind, path, sha256, size_bytes, status
            FROM artifacts
            WHERE episode_id IN ({placeholders})
              AND kind IN ({",".join("?" for _ in REQUIRED_ARTIFACT_KINDS)})
            ORDER BY episode_id, kind
            """,  # noqa: S608
            [*episode_ids, *REQUIRED_ARTIFACT_KINDS],
        ).fetchall()

    episode_keys = [str(row["episode_key"] or "").strip() for row in episode_rows]
    if len(episode_rows) != len(episode_ids):
        failures.append(
            {
                "episode_id": 0,
                "check": "episode_rows",
                "detail": f"expected {len(episode_ids)}, found {len(episode_rows)}",
            }
        )
    if any(not key for key in episode_keys):
        failures.append(
            {
                "episode_id": 0,
                "check": "episode_key_nonempty",
                "detail": "one or more episode_key values are empty",
            }
        )
    if len(set(episode_keys)) != len(episode_keys):
        failures.append(
            {
                "episode_id": 0,
                "check": "episode_key_unique",
                "detail": "duplicate episode_key values found",
            }
        )

    artifacts_by_episode: dict[int, dict[str, sqlite3.Row]] = {}
    for row in artifact_rows:
        artifacts_by_episode.setdefault(int(row["episode_id"]), {})[str(row["kind"])] = row

    verified_artifacts = 0
    for episode_id in episode_ids:
        corrected_path = transcripts / f"{episode_id}.corrected.md"
        review_path = reviews / f"{episode_id}.review.json"
        if not corrected_path.is_file() or corrected_path.stat().st_size == 0:
            add_failure(failures, episode_id, "corrected_file", "missing or empty")
        else:
            corrected_text = corrected_path.read_text(encoding="utf-8")
            if not any(header in corrected_text for header in APPROVED_HEADERS):
                add_failure(
                    failures,
                    episode_id,
                    "corrected_header",
                    f"missing one of {APPROVED_HEADERS}",
                )

        review: dict[str, Any] | None = None
        if not review_path.is_file() or review_path.stat().st_size == 0:
            add_failure(failures, episode_id, "review_file", "missing or empty")
        else:
            review = json.loads(review_path.read_text(encoding="utf-8"))
            if review.get("gate") != "PASS":
                add_failure(failures, episode_id, "review_gate", str(review.get("gate")))
            if review.get("raw_clean_srt_audio_modified") is not False:
                add_failure(
                    failures,
                    episode_id,
                    "raw_layer_preservation",
                    "review did not explicitly preserve raw/clean/SRT/audio",
                )
            counts = review.get("counts", {})
            if int(counts.get("unresolved_spans", -1)) != 0:
                add_failure(
                    failures,
                    episode_id,
                    "unresolved_spans",
                    str(counts.get("unresolved_spans")),
                )
            validation = review.get("validation", {})
            if validation.get("paid_api_used") is not False:
                add_failure(
                    failures,
                    episode_id,
                    "paid_api_used",
                    str(validation.get("paid_api_used")),
                )
            for flag in REQUIRED_PRESERVATION_FLAGS:
                if validation.get(flag) is not True:
                    add_failure(
                        failures,
                        episode_id,
                        flag,
                        str(validation.get(flag)),
                    )
            for flag in (
                "readability_gate_pass",
                "spoken_headings_marked",
                "spoken_heading_transition_coverage_complete",
                "spoken_heading_text_review_complete",
                "content_sequence_preserved_during_formatting",
            ):
                if validation.get(flag) is not True:
                    add_failure(
                        failures,
                        episode_id,
                        flag,
                        str(validation.get(flag)),
                    )
            if (
                validation.get("spoken_heading_policy_version")
                != SPOKEN_HEADING_POLICY_VERSION
            ):
                add_failure(
                    failures,
                    episode_id,
                    "spoken_heading_policy_version",
                    str(validation.get("spoken_heading_policy_version")),
                )
            if (
                validation.get("heading_text_review_policy_version")
                != HEADING_TEXT_REVIEW_POLICY_VERSION
            ):
                add_failure(
                    failures,
                    episode_id,
                    "heading_text_review_policy_version",
                    str(validation.get("heading_text_review_policy_version")),
                )
            coverage_path = (
                heading_coverage / f"{episode_id}.heading-coverage.json"
            )
            if not coverage_path.is_file():
                add_failure(
                    failures,
                    episode_id,
                    "heading_coverage_file",
                    "missing",
                )
            elif corrected_path.is_file():
                coverage = load_json(coverage_path)
                if coverage.get("gate") != "PASS":
                    add_failure(
                        failures,
                        episode_id,
                        "heading_coverage_gate",
                        str(coverage.get("gate")),
                    )
                if coverage.get("policy_version") != SPOKEN_HEADING_POLICY_VERSION:
                    add_failure(
                        failures,
                        episode_id,
                        "heading_coverage_policy_version",
                        str(coverage.get("policy_version")),
                    )
                if (
                    coverage.get("heading_text_review_policy_version")
                    != HEADING_TEXT_REVIEW_POLICY_VERSION
                ):
                    add_failure(
                        failures,
                        episode_id,
                        "heading_text_review_coverage_policy_version",
                        str(coverage.get("heading_text_review_policy_version")),
                    )
                current_corrected_hash = sha256_file(corrected_path)
                if coverage.get("corrected_after_sha256") != current_corrected_hash:
                    add_failure(
                        failures,
                        episode_id,
                        "heading_coverage_corrected_sha256",
                        (
                            f"coverage={coverage.get('corrected_after_sha256')}, "
                            f"file={current_corrected_hash}"
                        ),
                    )
                pending = [
                    item
                    for item in coverage.get("candidates", [])
                    if item.get("decision") == "restored"
                    and (item.get("heading_text_review") or {}).get("status")
                    not in {"approved", "replaced"}
                ]
                if pending:
                    add_failure(
                        failures,
                        episode_id,
                        "heading_text_review_pending",
                        ",".join(str(item.get("candidate_id")) for item in pending),
                    )
            correction_occurrences += int(counts.get("controlled_correction_occurrences", 0))
            omissions_restored += int(counts.get("omissions_restored", 0))
            unheard_additions_removed += int(counts.get("unheard_additions_removed", 0))

        episode_artifacts = artifacts_by_episode.get(episode_id, {})
        for kind in REQUIRED_ARTIFACT_KINDS:
            row = episode_artifacts.get(kind)
            if row is None:
                add_failure(failures, episode_id, "artifact_missing", kind)
                continue
            if row["status"] != "succeeded":
                add_failure(
                    failures,
                    episode_id,
                    "artifact_status",
                    f"{kind}: {row['status']}",
                )
                continue
            try:
                artifact_path = resolve_verification_artifact(
                    kind=kind,
                    episode_id=episode_id,
                    stored_path=str(row["path"] or ""),
                    managed_root=managed_root,
                    transcripts=transcripts,
                    reviews=reviews,
                )
            except (FileNotFoundError, ValueError) as exc:
                add_failure(failures, episode_id, "artifact_file", f"{kind}: {exc}")
                continue
            expected_size = int(row["size_bytes"] or -1)
            if artifact_path.stat().st_size != expected_size:
                add_failure(
                    failures,
                    episode_id,
                    "artifact_size",
                    f"{kind}: database={expected_size}, file={artifact_path.stat().st_size}",
                )
                continue
            expected_hash = str(row["sha256"] or "")
            actual_hash = sha256_file(artifact_path)
            if not expected_hash or actual_hash != expected_hash:
                add_failure(
                    failures,
                    episode_id,
                    "artifact_sha256",
                    f"{kind}: database={expected_hash}, file={actual_hash}",
                )
                continue
            verified_artifacts += 1

    payload = {
        "verified_at": datetime.now(UTC).isoformat(),
        "scope": {
            "start_episode_id": args.start,
            "end_episode_id": args.end,
            "expected_episode_count": len(episode_ids),
        },
        "gate": "PASS" if not failures else "FAIL",
        "counts": {
            "episode_rows": len(episode_rows),
            "unique_nonempty_episode_keys": len(set(episode_keys)),
            "review_pass": len(episode_ids)
            - sum(item["check"] == "review_gate" for item in failures),
            "verified_artifacts": verified_artifacts,
            "expected_artifacts": len(episode_ids) * len(REQUIRED_ARTIFACT_KINDS),
            "controlled_correction_occurrences": correction_occurrences,
            "omissions_restored": omissions_restored,
            "unheard_additions_removed": unheard_additions_removed,
            "failures": len(failures),
        },
        "checks": {
            "corrected_nonempty": True,
            "approved_header_present": True,
            "review_gate_pass": True,
            "unresolved_spans_zero": True,
            "paid_api_used": False,
            "raw_clean_srt_audio_preserved": True,
            "database_artifact_status_succeeded": True,
            "database_size_and_sha256_match": True,
            "episode_keys_unique_and_nonempty": True,
            "readability_gate_pass": True,
            "spoken_headings_marked": True,
            "spoken_heading_transition_coverage_complete": True,
            "spoken_heading_text_review_complete": True,
            "heading_coverage_hash_matches": True,
            "content_sequence_preserved_during_formatting": True,
        },
        "failures": failures,
    }
    if failures:
        for check_name in payload["checks"]:
            payload["checks"][check_name] = False
        payload["checks"]["paid_api_used"] = any(
            item["check"] == "paid_api_used" for item in failures
        )

    atomic_write_json(output, payload, managed_root=managed_root)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
