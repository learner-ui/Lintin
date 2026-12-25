from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import subprocess
import sys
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

POLICY_VERSION = "single-episode-verbatim-agent-v1"
TARGETED_WHISPERCPP_POLICY_VERSION = "targeted-whispercpp-evidence-v2"
TARGETED_WHISPERCPP_SETTINGS = {
    "requested_device": "auto",
    "language": "zh",
    "threads": 8,
    "padding_seconds": 5.0,
    "sample_seconds": 30.0,
}
REQUIRED_SOURCE_KINDS = (
    "audio",
    "transcript_raw",
    "transcript_clean",
    "transcript_srt",
)
PROJECT_ROOT = Path(__file__).resolve().parents[1]


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def sha256_json(payload: dict[str, Any]) -> str:
    encoded = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def run(command: list[str]) -> None:
    subprocess.run(command, cwd=PROJECT_ROOT, check=True)


def episode_and_artifacts(
    database: Path,
    episode_id: int,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    uri = f"file:{database.resolve()}?mode=ro"
    with sqlite3.connect(uri, uri=True) as connection:
        connection.row_factory = sqlite3.Row
        episode_row = connection.execute(
            """
            SELECT id, episode_key, guid, title, published_at, description,
                   duration_seconds
            FROM episodes
            WHERE id=?
            """,
            (episode_id,),
        ).fetchone()
        artifact_rows = connection.execute(
            """
            SELECT kind, path, sha256, size_bytes, status, model_or_tool_version
            FROM artifacts
            WHERE episode_id=?
            """,
            (episode_id,),
        ).fetchall()
    if episode_row is None:
        raise ValueError(f"episode {episode_id} not found")
    return dict(episode_row), {str(row["kind"]): dict(row) for row in artifact_rows}


def verified_source_artifacts(
    artifacts: dict[str, dict[str, Any]],
    *,
    managed_root: Path | None = None,
    transcripts: Path | None = None,
    episode_id: int | None = None,
) -> dict[str, dict[str, Any]]:
    verified: dict[str, dict[str, Any]] = {}
    for kind in REQUIRED_SOURCE_KINDS:
        item = artifacts.get(kind)
        if item is None or item.get("status") != "succeeded":
            raise ValueError(f"required source artifact is not succeeded: {kind}")
        stored_path = str(item["path"])
        if managed_root is not None:
            if transcripts is None or episode_id is None:
                raise ValueError("transcripts and episode_id are required with managed_root")
            suffix = {
                "audio": Path(stored_path).name,
                "transcript_raw": f"{episode_id}.raw.json",
                "transcript_clean": f"{episode_id}.clean.md",
                "transcript_srt": f"{episode_id}.srt",
            }[kind]
            fallback = (
                managed_root / "audio" / suffix
                if kind == "audio"
                else transcripts / suffix
            )
            path = resolve_managed_artifact_path(
                stored_path,
                managed_root,
                fallback_path=fallback,
                label=f"{kind} source artifact",
            )
        else:
            path = Path(stored_path).expanduser().resolve()
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"required source artifact is missing or empty: {path}")
        actual_hash = sha256_file(path)
        if item.get("sha256") != actual_hash:
            raise ValueError(f"source artifact hash mismatch: {kind}")
        verified[kind] = {
            "path": str(path),
            "sha256": actual_hash,
            "size_bytes": path.stat().st_size,
            "model_or_tool_version": item.get("model_or_tool_version"),
        }
    return verified


def evidence_is_valid(
    path: Path,
    audio_sha256: str,
    policy_version: str | None = None,
) -> bool:
    if not path.is_file() or path.stat().st_size == 0:
        return False
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return False
    return bool(
        payload.get("audio_sha256") == audio_sha256
        and (
            policy_version is None
            or payload.get("policy_version") == policy_version
        )
    )


def targeted_evidence_is_valid(
    path: Path,
    audio_sha256: str,
    model_path: Path,
) -> bool:
    """Require the tested Metal-first v2 policy, not merely a matching audio hash."""
    if not evidence_is_valid(
        path,
        audio_sha256,
        TARGETED_WHISPERCPP_POLICY_VERSION,
    ):
        return False
    payload = load_json(path)
    devices_used = payload.get("devices_used")
    return bool(
        payload.get("backend") == "whisper.cpp"
        and payload.get("model_path") == str(model_path.resolve())
        and payload.get("settings") == TARGETED_WHISPERCPP_SETTINGS
        and isinstance(devices_used, list)
        and devices_used
        and payload.get("windows")
    )


def prepare(args: argparse.Namespace) -> None:
    database = args.database.resolve()
    managed_root = args.transcripts.expanduser().resolve(strict=False).parent
    transcripts = ensure_managed_path(args.transcripts, managed_root, label="transcripts")
    reviews = ensure_managed_path(args.reviews, managed_root, label="reviews")
    evidence_root = ensure_managed_path(
        args.evidence_root,
        managed_root,
        label="evidence root",
    )
    heading_coverage = ensure_managed_path(
        args.heading_coverage,
        managed_root,
        label="heading coverage",
    )
    agent_reports = ensure_managed_path(
        args.agent_reports,
        managed_root,
        label="agent reports",
    )
    output = args.output or (
        agent_reports / f"{args.episode_id}.review-task.json"
    )
    output = ensure_managed_path(output, managed_root, label="review task output")
    episode, artifacts = episode_and_artifacts(database, args.episode_id)
    sources = verified_source_artifacts(
        artifacts,
        managed_root=managed_root,
        transcripts=transcripts,
        episode_id=args.episode_id,
    )
    audio_sha256 = str(sources["audio"]["sha256"])
    unprompted = evidence_root / "mlx-unprompted" / f"{args.episode_id}.json"
    comparison = evidence_root / "mlx-comparisons" / f"{args.episode_id}.json"
    targeted = evidence_root / "whispercpp-targeted" / f"{args.episode_id}.json"

    if not evidence_is_valid(unprompted, audio_sha256):
        if args.reuse_only:
            raise ValueError("unprompted MLX evidence is missing or stale")
        run(
            [
                sys.executable,
                "scripts/generate_review_asr.py",
                "--database",
                str(database),
                "--output-dir",
                str(evidence_root / "mlx-unprompted"),
                "--data-root",
                str(managed_root),
                "--start-id",
                str(args.episode_id),
                "--end-id",
                str(args.episode_id),
            ]
        )
    if not evidence_is_valid(comparison, audio_sha256):
        if args.reuse_only:
            raise ValueError("MLX comparison evidence is missing or stale")
        run(
            [
                sys.executable,
                "scripts/compare_review_asr.py",
                "--raw",
                sources["transcript_raw"]["path"],
                "--review-asr",
                str(unprompted),
                "--output",
                str(comparison),
            ]
        )
    if not targeted_evidence_is_valid(
        targeted,
        audio_sha256,
        args.whisper_model,
    ):
        if args.reuse_only:
            raise ValueError("targeted whisper.cpp evidence is missing or stale")
        run(
            [
                sys.executable,
                "scripts/generate_targeted_whispercpp_evidence.py",
                "--episode-id",
                str(args.episode_id),
                "--raw",
                sources["transcript_raw"]["path"],
                "--review-asr",
                str(unprompted),
                "--comparison",
                str(comparison),
                "--output",
                str(targeted),
                "--whisper-cli",
                str(args.whisper_cli.resolve()),
                "--ffmpeg",
                str(args.ffmpeg.resolve()),
                "--model",
                str(args.whisper_model.resolve()),
            ]
        )

    evidence = {
        "mlx_unprompted": {
            "path": str(unprompted),
            "sha256": sha256_file(unprompted),
        },
        "mlx_comparison": {
            "path": str(comparison),
            "sha256": sha256_file(comparison),
        },
        "whispercpp_targeted": {
            "path": str(targeted),
            "sha256": sha256_file(targeted),
        },
    }
    fingerprint_payload = {
        "policy_version": POLICY_VERSION,
        "episode_id": args.episode_id,
        "episode_key": episode["episode_key"],
        "source_hashes": {kind: item["sha256"] for kind, item in sources.items()},
        "evidence_hashes": {name: item["sha256"] for name, item in evidence.items()},
    }
    payload = {
        "created_at": now_iso(),
        "policy_version": POLICY_VERSION,
        "status": "READY_FOR_AGENT_REVIEW",
        "episode": episode,
        "input_fingerprint": sha256_json(fingerprint_payload),
        "source_artifacts": sources,
        "evidence": evidence,
        "paid_api_used": False,
        "required_agent_gates": [
            "full local-ASR disagreement review",
            "names, companies, products, English, numbers, dates and money verified",
            "no summarization, synonym replacement, reduplication collapse or omitted particles",
            "every ASR transition gap classified",
            "every restored heading receives approve, replace or remove review",
            "every final Markdown heading receives audio-backed approve, replace or remove review",
            "readability audit passes without lexical rewriting",
            "raw, clean, SRT and audio hashes remain unchanged",
            "SQLite artifact hashes and final single-episode verifier pass",
        ],
        "expected_outputs": {
            "corrected": str(
                (transcripts / f"{args.episode_id}.corrected.md").resolve()
            ),
            "review": str(
                (reviews / f"{args.episode_id}.review.json").resolve()
            ),
            "heading_coverage": str(
                (
                    heading_coverage
                    / f"{args.episode_id}.heading-coverage.json"
                ).resolve()
            ),
            "all_heading_audit": str(
                (
                    agent_reports
                    / f"{args.episode_id}.all-heading-audit.json"
                ).resolve()
            ),
        },
    }
    if output.is_file():
        existing = load_json(output)
        if (
            existing.get("policy_version") == POLICY_VERSION
            and existing.get("input_fingerprint") == payload["input_fingerprint"]
        ):
            existing["status"] = "READY_FOR_AGENT_REVIEW"
            existing["mode"] = "reuse"
            print(json.dumps(existing, ensure_ascii=False, indent=2))
            return
    atomic_write_json(output, payload)
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def current_final_hashes(
    args: argparse.Namespace,
    sources: dict[str, dict[str, Any]],
    *,
    transcripts: Path | None = None,
    reviews: Path | None = None,
    heading_coverage: Path | None = None,
    agent_reports: Path | None = None,
) -> dict[str, str]:
    transcripts = transcripts or args.transcripts
    reviews = reviews or args.reviews
    heading_coverage = heading_coverage or args.heading_coverage
    agent_reports = agent_reports or args.agent_reports
    paths = {
        "corrected": transcripts / f"{args.episode_id}.corrected.md",
        "review": reviews / f"{args.episode_id}.review.json",
        "heading_coverage": (
            heading_coverage / f"{args.episode_id}.heading-coverage.json"
        ),
        "all_heading_audit": (
            agent_reports / f"{args.episode_id}.all-heading-audit.json"
        ),
    }
    hashes = {name: sha256_file(path) for name, path in paths.items()}
    hashes.update(
        {
            f"source_{kind}": str(item["sha256"])
            for kind, item in sources.items()
        }
    )
    return hashes


def final_is_reusable(
    final_path: Path,
    verification_path: Path,
    current_hashes: dict[str, str],
) -> bool:
    if not final_path.is_file() or not verification_path.is_file():
        return False
    final = load_json(final_path)
    verification = load_json(verification_path)
    return bool(
        final.get("policy_version") == POLICY_VERSION
        and final.get("gate") == "PASS"
        and final.get("artifact_hashes") == current_hashes
        and verification.get("gate") == "PASS"
    )


def gate(args: argparse.Namespace) -> None:
    database = args.database.resolve()
    managed_root = args.transcripts.expanduser().resolve(strict=False).parent
    transcripts = ensure_managed_path(args.transcripts, managed_root, label="transcripts")
    reviews = ensure_managed_path(args.reviews, managed_root, label="reviews")
    heading_coverage = ensure_managed_path(
        args.heading_coverage,
        managed_root,
        label="heading coverage",
    )
    readability = ensure_managed_path(args.readability, managed_root, label="readability")
    agent_reports = ensure_managed_path(
        args.agent_reports,
        managed_root,
        label="agent reports",
    )
    args.transcripts = transcripts
    args.reviews = reviews
    args.heading_coverage = heading_coverage
    args.agent_reports = agent_reports
    episode, artifacts = episode_and_artifacts(database, args.episode_id)
    sources = verified_source_artifacts(
        artifacts,
        managed_root=managed_root,
        transcripts=transcripts,
        episode_id=args.episode_id,
    )
    corrected = transcripts / f"{args.episode_id}.corrected.md"
    review_path = reviews / f"{args.episode_id}.review.json"
    coverage = heading_coverage / f"{args.episode_id}.heading-coverage.json"
    all_heading_audit = agent_reports / f"{args.episode_id}.all-heading-audit.json"
    for path in (corrected, review_path, coverage, all_heading_audit):
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"required final gate input missing or empty: {path}")

    review = load_json(review_path)
    validation = review.get("validation", {})
    required_flags = (
        "spoken_heading_transition_coverage_complete",
        "spoken_heading_text_review_complete",
        "all_spoken_headings_reviewed",
    )
    missing_flags = [name for name in required_flags if validation.get(name) is not True]
    if missing_flags:
        raise ValueError(f"review is missing final quality gates: {missing_flags}")
    if validation.get("paid_api_used") is not False:
        raise ValueError("paid API use is not allowed by this local workflow")
    if review.get("gate") != "PASS":
        raise ValueError(f"review gate is not PASS: {review.get('gate')}")
    all_heading = load_json(all_heading_audit)
    if (
        all_heading.get("gate") != "PASS"
        or all_heading.get("policy_version") != "all-spoken-heading-review-v1"
        or all_heading.get("raw_sha256") != sources["transcript_raw"]["sha256"]
        or all_heading.get("audio_sha256") != sources["audio"]["sha256"]
    ):
        raise ValueError("all-heading audit does not match the current raw/audio inputs")
    heading_coverage_payload = load_json(coverage)
    protected = heading_coverage_payload.get("protected_hashes_after", {})
    expected_protected = {
        "raw": sources["transcript_raw"]["sha256"],
        "clean": sources["transcript_clean"]["sha256"],
        "srt": sources["transcript_srt"]["sha256"],
        "audio": sources["audio"]["sha256"],
    }
    if (
        heading_coverage_payload.get("gate") != "PASS"
        or protected != expected_protected
    ):
        raise ValueError("heading coverage gate or protected hashes are stale")

    verification = (agent_reports / f"{args.episode_id}.verification.json").resolve()
    final_path = (agent_reports / f"{args.episode_id}.final.json").resolve()
    hashes_before = current_final_hashes(
        args,
        sources,
        transcripts=transcripts,
        reviews=reviews,
        heading_coverage=heading_coverage,
        agent_reports=agent_reports,
    )
    if final_is_reusable(final_path, verification, hashes_before):
        payload = load_json(final_path)
        payload["mode"] = "reuse"
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return

    if not args.check_only:
        readability_summary = (
            agent_reports / f"{args.episode_id}.readability-summary.json"
        )
        run(
            [
                sys.executable,
                "scripts/audit_corrected_transcript_readability.py",
                "--transcripts",
                str(transcripts),
                "--reviews",
                str(reviews),
                "--audits",
                str(readability),
                "--database",
                str(database),
                "--start",
                str(args.episode_id),
                "--end",
                str(args.episode_id),
                "--output",
                str(readability_summary.resolve()),
                "--update-reviews",
            ]
        )
        run(
            [
                sys.executable,
                "scripts/finalize_transcript_review.py",
                "--episode-id",
                str(args.episode_id),
                "--corrected",
                str(corrected.resolve()),
                "--review",
                str(review_path.resolve()),
                "--database",
                str(database),
            ]
        )

    run(
        [
            sys.executable,
            "scripts/verify_transcript_review_batch.py",
            "--database",
            str(database),
            "--transcripts",
            str(transcripts),
            "--reviews",
            str(reviews),
            "--heading-coverage",
            str(args.heading_coverage),
            "--start",
            str(args.episode_id),
            "--end",
            str(args.episode_id),
            "--output",
            str(verification),
        ]
    )
    verified = load_json(verification)
    if verified.get("gate") != "PASS":
        raise RuntimeError("single-episode final verifier failed")
    hashes_after = current_final_hashes(
        args,
        sources,
        transcripts=transcripts,
        reviews=reviews,
        heading_coverage=args.heading_coverage,
        agent_reports=agent_reports,
    )
    payload = {
        "created_at": now_iso(),
        "policy_version": POLICY_VERSION,
        "episode_id": args.episode_id,
        "episode_key": episode["episode_key"],
        "gate": "PASS",
        "human_gold": False,
        "paid_api_used": False,
        "artifact_hashes": hashes_after,
        "verification": str(verification),
        "corrected": str(corrected.resolve()),
        "review": str(review_path.resolve()),
    }
    atomic_write_json(final_path, payload)
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description=(
            "Prepare and hard-gate one podcast episode for the "
            "transcribe-podcast-news-verbatim Codex skill."
        )
    )
    result.add_argument("--database", type=Path, default=Path("data/podcast-news-lab.sqlite3"))
    result.add_argument("--transcripts", type=Path, default=Path("data/transcripts"))
    result.add_argument(
        "--reviews",
        type=Path,
        default=Path("data/reports/transcript-reviews"),
    )
    result.add_argument(
        "--evidence-root",
        type=Path,
        default=Path("data/reports/transcript-reviews/evidence"),
    )
    result.add_argument(
        "--heading-coverage",
        type=Path,
        default=Path("data/reports/transcript-heading-coverage"),
    )
    result.add_argument(
        "--readability",
        type=Path,
        default=Path("data/reports/transcript-readability"),
    )
    result.add_argument(
        "--agent-reports",
        type=Path,
        default=Path("data/reports/transcript-agent"),
    )
    subparsers = result.add_subparsers(dest="command", required=True)
    prepare_parser = subparsers.add_parser("prepare")
    prepare_parser.add_argument("--episode-id", type=int, required=True)
    prepare_parser.add_argument("--reuse-only", action="store_true")
    prepare_parser.add_argument("--output", type=Path)
    prepare_parser.add_argument(
        "--whisper-cli",
        type=Path,
        default=Path("/opt/homebrew/bin/whisper-cli"),
    )
    prepare_parser.add_argument(
        "--ffmpeg",
        type=Path,
        default=Path("/opt/homebrew/bin/ffmpeg"),
    )
    prepare_parser.add_argument(
        "--whisper-model",
        type=Path,
        default=Path(
            "models/whisper/ggml-large-v3-turbo.bin"
        ),
    )
    gate_parser = subparsers.add_parser("gate")
    gate_parser.add_argument("--episode-id", type=int, required=True)
    gate_parser.add_argument("--check-only", action="store_true")
    return result


def main() -> None:
    args = parser().parse_args()
    if args.command == "prepare":
        prepare(args)
    elif args.command == "gate":
        gate(args)
    else:
        raise AssertionError(args.command)


if __name__ == "__main__":
    main()
