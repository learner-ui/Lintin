from __future__ import annotations

import argparse
import hashlib
import json
import tempfile
from pathlib import Path
from typing import Any

from generate_targeted_whispercpp_evidence import transcribe_window

try:
    from transcript_heading_repair import (
        BODY_MARKER,
        HEADLINE_ACTION,
        KNOWN_HALLUCINATION,
        POLICY_VERSION,
        SOURCE_OR_DATE_START,
        STRUCTURAL_HEADING,
        TRIM_PUNCTUATION,
        TransitionCandidate,
        boundary_map,
        candidate_from_report,
        classify_candidate,
        content_key,
        content_positions,
        heading_text_is_plausible,
        insert_spoken_heading,
        normalize_for_comparison,
        normalize_typographic_spacing,
        raw_boundary_for_candidate,
        report_gate,
        result_counts,
        select_transition_candidates,
        text_inside_gap,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_heading_repair import (
        BODY_MARKER,
        HEADLINE_ACTION,
        KNOWN_HALLUCINATION,
        POLICY_VERSION,
        SOURCE_OR_DATE_START,
        STRUCTURAL_HEADING,
        TRIM_PUNCTUATION,
        TransitionCandidate,
        boundary_map,
        candidate_from_report,
        classify_candidate,
        content_key,
        content_positions,
        heading_text_is_plausible,
        insert_spoken_heading,
        normalize_for_comparison,
        normalize_typographic_spacing,
        raw_boundary_for_candidate,
        report_gate,
        result_counts,
        select_transition_candidates,
        text_inside_gap,
    )

try:
    from transcript_heading_repair_application import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        now_iso,
        protected_hashes,
        publish_corrected_transcript,
        reusable_coverage_report,
        sha256_file,
        update_review,
        validate_repair_paths,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_heading_repair_application import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        now_iso,
        protected_hashes,
        publish_corrected_transcript,
        reusable_coverage_report,
        sha256_file,
        update_review,
        validate_repair_paths,
    )

__all__ = [
    "BODY_MARKER",
    "HEADLINE_ACTION",
    "KNOWN_HALLUCINATION",
    "POLICY_VERSION",
    "SOURCE_OR_DATE_START",
    "STRUCTURAL_HEADING",
    "TRIM_PUNCTUATION",
    "TransitionCandidate",
    "boundary_map",
    "candidate_from_report",
    "classify_candidate",
    "content_key",
    "content_positions",
    "heading_text_is_plausible",
    "insert_spoken_heading",
    "normalize_for_comparison",
    "normalize_typographic_spacing",
    "raw_boundary_for_candidate",
    "report_gate",
    "result_counts",
    "select_transition_candidates",
    "text_inside_gap",
    "atomic_write_json",
    "decode_candidate",
    "ensure_managed_path",
    "load_json",
    "main",
    "now_iso",
    "process_episode",
    "protected_hashes",
    "publish_corrected_transcript",
    "resolve_existing_report",
    "reusable_coverage_report",
    "sha256_file",
    "update_review",
    "validate_repair_paths",
]


def decode_candidate(
    *,
    candidate: TransitionCandidate,
    whisper_cli: Path,
    ffmpeg: Path,
    model: Path,
    audio_path: Path,
    audio_duration_seconds: float,
    padding_seconds: float,
    language: str,
    threads: int,
    temp_prefix: str,
) -> dict[str, Any]:
    start = max(0.0, candidate.gap_start_seconds - padding_seconds)
    end = min(audio_duration_seconds, candidate.gap_end_seconds + padding_seconds)
    with tempfile.TemporaryDirectory(prefix=temp_prefix) as temp:
        window = transcribe_window(
            whisper_cli=whisper_cli,
            ffmpeg=ffmpeg,
            model_path=model,
            audio_path=audio_path,
            start=start,
            end=end,
            work_dir=Path(temp),
            language=language,
            threads=threads,
        )
    window["gap_text"] = text_inside_gap(window, candidate)
    return window


def resolve_existing_report(
    *,
    episode_id: int,
    report: dict[str, Any],
    coverage_path: Path,
    raw: dict[str, Any],
    corrected_path: Path,
    review_path: Path,
    transcripts: Path,
    audio_path: Path,
    whisper_cli: Path,
    ffmpeg: Path,
    model: Path,
    language: str,
    threads: int,
    managed_root: Path | None = None,
) -> dict[str, Any]:
    raw_segments = list(raw.get("segments") or [])
    audio_duration = float(raw["audio_duration_seconds"])
    corrected_before = corrected_path.read_text(encoding="utf-8")
    hashes_before = protected_hashes(
        episode_id=episode_id,
        transcripts=transcripts,
        audio_path=audio_path,
        managed_root=managed_root,
    )
    results = list(report.get("candidates") or [])
    for number, item in enumerate(
        [value for value in results if value["decision"] == "needs_audio_review"],
        start=1,
    ):
        candidate = candidate_from_report(item)
        print(
            f"[episode {episode_id} resolve {number}] "
            f"{candidate.gap_start_seconds:.2f}-{candidate.gap_end_seconds:.2f}s",
            flush=True,
        )
        third = decode_candidate(
            candidate=candidate,
            whisper_cli=whisper_cli,
            ffmpeg=ffmpeg,
            model=model,
            audio_path=audio_path,
            audio_duration_seconds=audio_duration,
            padding_seconds=1.0,
            language=language,
            threads=threads,
            temp_prefix=f"pnlab-heading-{episode_id}-c-",
        )
        decision, heading, similarity = classify_candidate(
            first=item["first_decode"],
            second=item.get("second_decode"),
            third=third,
            corrected_text=corrected_before,
        )
        item["third_decode"] = third
        if decision == "needs_audio_review":
            fourth = decode_candidate(
                candidate=candidate,
                whisper_cli=whisper_cli,
                ffmpeg=ffmpeg,
                model=model,
                audio_path=audio_path,
                audio_duration_seconds=audio_duration,
                padding_seconds=0.2,
                language=language,
                threads=threads,
                temp_prefix=f"pnlab-heading-{episode_id}-d-",
            )
            decision, heading, similarity = classify_candidate(
                first=item["first_decode"],
                second=item.get("second_decode"),
                third=third,
                fourth=fourth,
                corrected_text=corrected_before,
            )
            item["fourth_decode"] = fourth
        item["decode_similarity"] = round(similarity, 6) if similarity is not None else None
        item["decision"] = decision
        item["heading"] = heading

    corrected_after = corrected_before
    newly_restored = []
    candidates = {item["candidate_id"]: candidate_from_report(item) for item in results}
    for item in sorted(
        [value for value in results if value["decision"] == "confirmed_missing"],
        key=lambda value: float(value["gap_start_seconds"]),
        reverse=True,
    ):
        corrected_after, changed = insert_spoken_heading(
            corrected_after,
            raw_segments,
            candidates[item["candidate_id"]],
            str(item["heading"]),
        )
        if changed:
            item["decision"] = "restored"
            item["heading_text_review"] = {"status": "pending"}
            newly_restored.append(item)
        else:
            item["decision"] = "covered_existing"

    if newly_restored:
        publish_corrected_transcript(
            corrected_path=corrected_path,
            coverage_path=coverage_path,
            episode_id=episode_id,
            before_text=corrected_before,
            after_text=corrected_after,
            managed_root=managed_root,
        )

    counts = result_counts(results)
    report.update(
        {
            "created_at": now_iso(),
            "mode": "apply",
            "gate": report_gate(results),
            "counts": counts,
            "protected_hashes_before": hashes_before,
            "resolution_before_sha256": hashlib.sha256(
                corrected_before.encode("utf-8")
            ).hexdigest(),
            "corrected_after_sha256": hashlib.sha256(corrected_after.encode("utf-8")).hexdigest(),
            "candidates": results,
        }
    )
    hashes_after = protected_hashes(
        episode_id=episode_id,
        transcripts=transcripts,
        audio_path=audio_path,
        managed_root=managed_root,
    )
    if hashes_before != hashes_after:
        raise RuntimeError(f"episode {episode_id}: protected artifact changed")
    report["protected_hashes_after"] = hashes_after
    atomic_write_json(coverage_path, report, managed_root=managed_root)
    update_review(
        review_path=review_path,
        coverage_path=coverage_path,
        episode_results=results,
        restored=newly_restored,
        managed_root=managed_root,
    )
    return report


def process_episode(
    *,
    episode_id: int,
    transcripts: Path,
    reviews: Path,
    unprompted_dir: Path,
    output_dir: Path,
    whisper_cli: Path,
    ffmpeg: Path,
    model: Path,
    language: str,
    threads: int,
    apply: bool,
) -> dict[str, Any]:
    (
        transcripts,
        reviews,
        unprompted_dir,
        output_dir,
        _unused_audio,
        managed_root,
    ) = validate_repair_paths(
        transcripts=transcripts,
        reviews=reviews,
        unprompted_dir=unprompted_dir,
        output_dir=output_dir,
    )
    raw_path = transcripts / f"{episode_id}.raw.json"
    corrected_path = transcripts / f"{episode_id}.corrected.md"
    review_path = reviews / f"{episode_id}.review.json"
    unprompted_path = unprompted_dir / f"{episode_id}.json"
    coverage_path = output_dir / f"{episode_id}.heading-coverage.json"
    raw = load_json(raw_path)
    unprompted = load_json(unprompted_path)
    audio_path = Path(str(unprompted["audio_path"]))
    (
        _transcripts,
        _reviews,
        _unprompted_dir,
        _output_dir,
        audio_path,
        _managed_root,
    ) = validate_repair_paths(
        transcripts=transcripts,
        reviews=reviews,
        unprompted_dir=unprompted_dir,
        output_dir=output_dir,
        audio_path=audio_path,
    )
    assert audio_path is not None
    audio_duration = float(raw["audio_duration_seconds"])
    raw_segments = list(raw.get("segments") or [])
    corrected_before = corrected_path.read_text(encoding="utf-8")
    candidates = select_transition_candidates(raw_segments)
    hashes_before = protected_hashes(
        episode_id=episode_id,
        transcripts=transcripts,
        audio_path=audio_path,
        managed_root=managed_root,
    )
    if apply:
        reusable = reusable_coverage_report(
            coverage_path=coverage_path,
            corrected_path=corrected_path,
            current_protected_hashes=hashes_before,
        )
        if reusable is not None:
            print(f"[episode {episode_id}] reuse completed heading coverage", flush=True)
            return reusable
        if coverage_path.is_file():
            existing_report = load_json(coverage_path)
            if (
                existing_report.get("policy_version") == POLICY_VERSION
                and existing_report.get("gate") == "NEEDS_AUDIO_REVIEW"
            ):
                return resolve_existing_report(
                    episode_id=episode_id,
                    report=existing_report,
                    coverage_path=coverage_path,
                    raw=raw,
                    corrected_path=corrected_path,
                    review_path=review_path,
                    transcripts=transcripts,
                    audio_path=audio_path,
                    whisper_cli=whisper_cli,
                    ffmpeg=ffmpeg,
                    model=model,
                    language=language,
                    threads=threads,
                    managed_root=managed_root,
                )

    results = []
    for number, candidate in enumerate(candidates, start=1):
        print(
            f"[episode {episode_id} {number}/{len(candidates)}] "
            f"{candidate.gap_start_seconds:.2f}-{candidate.gap_end_seconds:.2f}s",
            flush=True,
        )
        first = decode_candidate(
            candidate=candidate,
            whisper_cli=whisper_cli,
            ffmpeg=ffmpeg,
            model=model,
            audio_path=audio_path,
            audio_duration_seconds=audio_duration,
            padding_seconds=2.5,
            language=language,
            threads=threads,
            temp_prefix=f"pnlab-heading-{episode_id}-a-",
        )
        provisional, _heading, _similarity = classify_candidate(
            first=first,
            second=None,
            corrected_text=corrected_before,
        )
        second = None
        if provisional != "covered_existing":
            second = decode_candidate(
                candidate=candidate,
                whisper_cli=whisper_cli,
                ffmpeg=ffmpeg,
                model=model,
                audio_path=audio_path,
                audio_duration_seconds=audio_duration,
                padding_seconds=5.0,
                language=language,
                threads=threads,
                temp_prefix=f"pnlab-heading-{episode_id}-b-",
            )
        decision, heading, similarity = classify_candidate(
            first=first,
            second=second,
            corrected_text=corrected_before,
        )
        results.append(
            {
                "candidate_id": candidate.candidate_id,
                "segment_index": candidate.segment_index,
                "gap_start_seconds": round(candidate.gap_start_seconds, 3),
                "gap_end_seconds": round(candidate.gap_end_seconds, 3),
                "gap_seconds": round(candidate.gap_seconds, 3),
                "previous_text": candidate.previous_text,
                "next_text": candidate.next_text,
                "first_decode": first,
                "second_decode": second,
                "decode_similarity": (round(similarity, 6) if similarity is not None else None),
                "decision": decision,
                "heading": heading,
            }
        )

    corrected_after = corrected_before
    restored = []
    confirmed = [item for item in results if item["decision"] == "confirmed_missing"]
    candidate_by_id = {candidate.candidate_id: candidate for candidate in candidates}
    if apply:
        for item in sorted(
            confirmed,
            key=lambda value: float(value["gap_start_seconds"]),
            reverse=True,
        ):
            heading = str(item["heading"])
            corrected_after, changed = insert_spoken_heading(
                corrected_after,
                raw_segments,
                candidate_by_id[item["candidate_id"]],
                heading,
            )
            if changed:
                restored.append(item)
                item["decision"] = "restored"
                item["heading_text_review"] = {"status": "pending"}

    report = {
        "episode_id": episode_id,
        "created_at": now_iso(),
        "policy_version": POLICY_VERSION,
        "mode": "apply" if apply else "dry-run",
        "gate": report_gate(results),
        "audio_path": str(audio_path),
        "audio_sha256": sha256_file(audio_path),
        "raw_clean_srt_audio_modified": False,
        "paid_api_used": False,
        "counts": result_counts(results),
        "protected_hashes_before": hashes_before,
        "corrected_before_sha256": hashlib.sha256(corrected_before.encode("utf-8")).hexdigest(),
        "corrected_after_sha256": hashlib.sha256(corrected_after.encode("utf-8")).hexdigest(),
        "candidates": results,
    }

    if apply:
        if restored:
            publish_corrected_transcript(
                corrected_path=corrected_path,
                coverage_path=coverage_path,
                episode_id=episode_id,
                before_text=corrected_before,
                after_text=corrected_after,
                managed_root=managed_root,
            )
        hashes_after = protected_hashes(
            episode_id=episode_id,
            transcripts=transcripts,
            audio_path=audio_path,
            managed_root=managed_root,
        )
        if hashes_before != hashes_after:
            raise RuntimeError(f"episode {episode_id}: raw/clean/SRT/audio integrity changed")
        report["protected_hashes_after"] = hashes_after
        atomic_write_json(coverage_path, report, managed_root=managed_root)
        update_review(
            review_path=review_path,
            coverage_path=coverage_path,
            episode_results=results,
            restored=restored,
            managed_root=managed_root,
        )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Audit every ASR transition gap before a source/date-led news body, "
            "restore locally confirmed spoken headings only in corrected transcripts, "
            "and reject unresolved coverage."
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
        "--unprompted-dir",
        type=Path,
        default=Path("data/reports/transcript-reviews/evidence/mlx-unprompted"),
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("data/reports/transcript-heading-coverage"),
    )
    parser.add_argument(
        "--summary",
        type=Path,
        default=Path("data/reports/transcript-heading-coverage/batch-summary.json"),
    )
    parser.add_argument(
        "--whisper-cli",
        type=Path,
        default=Path("/opt/homebrew/bin/whisper-cli"),
    )
    parser.add_argument(
        "--ffmpeg",
        type=Path,
        default=Path("/opt/homebrew/bin/ffmpeg"),
    )
    parser.add_argument(
        "--model",
        type=Path,
        default=Path(
            "models/whisper/ggml-large-v3-turbo.bin"
        ),
    )
    parser.add_argument("--language", default="zh")
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    (
        transcripts,
        reviews,
        unprompted_dir,
        output_dir,
        _unused_audio,
        managed_root,
    ) = validate_repair_paths(
        transcripts=args.transcripts,
        reviews=args.reviews,
        unprompted_dir=args.unprompted_dir,
        output_dir=args.output_dir,
    )
    summary_path = ensure_managed_path(args.summary, managed_root, label="batch summary")

    episodes = []
    failures = []
    for episode_id in range(args.start, args.end + 1):
        try:
            episodes.append(
                process_episode(
                    episode_id=episode_id,
                    transcripts=transcripts,
                    reviews=reviews,
                    unprompted_dir=unprompted_dir,
                    output_dir=output_dir,
                    whisper_cli=args.whisper_cli.resolve(),
                    ffmpeg=args.ffmpeg.resolve(),
                    model=args.model.resolve(),
                    language=args.language,
                    threads=args.threads,
                    apply=args.apply,
                )
            )
        except Exception as exc:  # noqa: BLE001 - retain per-episode failure evidence
            failures.append({"episode_id": episode_id, "error": str(exc)})

    unresolved = sum(int(item["counts"]["unresolved"]) for item in episodes)
    heading_text_review_pending = sum(
        int(item["counts"].get("heading_text_review_pending", 0)) for item in episodes
    )
    if failures or unresolved:
        gate = "NEEDS_AUDIO_REVIEW"
    elif heading_text_review_pending:
        gate = "NEEDS_HEADING_TEXT_REVIEW"
    else:
        gate = "PASS"
    summary = {
        "created_at": now_iso(),
        "policy_version": POLICY_VERSION,
        "mode": "apply" if args.apply else "dry-run",
        "scope": {"start": args.start, "end": args.end},
        "gate": gate,
        "counts": {
            "episodes": len(episodes),
            "candidates": sum(item["counts"]["candidates"] for item in episodes),
            "covered_existing": sum(item["counts"]["covered_existing"] for item in episodes),
            "no_spoken_heading": sum(item["counts"]["no_spoken_heading"] for item in episodes),
            "confirmed_missing": sum(item["counts"]["confirmed_missing"] for item in episodes),
            "restored": sum(item["counts"]["restored"] for item in episodes),
            "unresolved": unresolved,
            "heading_text_review_pending": heading_text_review_pending,
            "failures": len(failures),
        },
        "failures": failures,
        "episodes": [
            {
                "episode_id": item["episode_id"],
                "gate": item["gate"],
                "counts": item["counts"],
            }
            for item in episodes
        ],
    }
    atomic_write_json(summary_path, summary, managed_root=managed_root)
    print(json.dumps(summary["counts"] | {"gate": summary["gate"]}, ensure_ascii=False))
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
