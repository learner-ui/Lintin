from __future__ import annotations

import argparse
import json
import subprocess
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

try:
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        resolve_managed_artifact_path,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        load_json,
        resolve_managed_artifact_path,
    )

POLICY_VERSION = "targeted-whispercpp-evidence-v2"
DEFAULT_PADDING_SECONDS = 5.0
DEFAULT_SAMPLE_SECONDS = 30.0


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def merge_windows(
    comparison: dict[str, Any],
    duration: float,
    padding: float,
    sample_seconds: float,
) -> list[tuple[float, float, list[str]]]:
    requested: list[tuple[float, float, str]] = []
    for item in comparison.get("flagged_windows", []):
        if "local_asr_disagreement" not in item.get("review_reasons", []):
            continue
        requested.append(
            (
                max(0.0, float(item["start_seconds"]) - padding),
                min(duration, float(item["end_seconds"]) + padding),
                "local_asr_disagreement",
            )
        )

    if duration > 0 and sample_seconds > 0:
        sample_starts = (
            0.0,
            max(0.0, duration / 2 - sample_seconds / 2),
            max(0.0, duration - sample_seconds),
        )
        for start in sample_starts:
            requested.append(
                (
                    start,
                    min(duration, start + sample_seconds),
                    "beginning_middle_end_sample",
                )
            )

    requested.sort(key=lambda item: (item[0], item[1]))
    merged: list[tuple[float, float, list[str]]] = []
    for start, end, reason in requested:
        if not merged or start > merged[-1][1] + 0.25:
            merged.append((start, end, [reason]))
            continue
        previous_start, previous_end, reasons = merged[-1]
        if reason not in reasons:
            reasons.append(reason)
        merged[-1] = (previous_start, max(previous_end, end), reasons)
    return merged


def valid_existing(
    path: Path,
    audio_sha256: str,
    model_path: Path,
    settings: dict[str, Any],
) -> bool:
    if not path.is_file() or path.stat().st_size == 0:
        return False
    try:
        payload = load_json(path)
    except (OSError, json.JSONDecodeError):
        return False
    return bool(
        payload.get("policy_version") == POLICY_VERSION
        and payload.get("audio_sha256") == audio_sha256
        and payload.get("model_path") == str(model_path)
        and payload.get("settings") == settings
        and payload.get("windows")
    )


def whisper_command(
    *,
    whisper_cli: Path,
    model_path: Path,
    wav_path: Path,
    output_base: Path,
    language: str,
    threads: int,
    device: str,
) -> list[str]:
    command = [
        str(whisper_cli),
        "-m",
        str(model_path),
        "-f",
        str(wav_path),
        "-l",
        language,
        "-t",
        str(threads),
    ]
    if device == "cpu":
        command.append("-ng")
    command.extend(["-oj", "-of", str(output_base), "-np"])
    return command


def run_whisper_cli(
    *,
    whisper_cli: Path,
    model_path: Path,
    wav_path: Path,
    output_base: Path,
    language: str,
    threads: int,
    requested_device: str,
) -> tuple[subprocess.CompletedProcess[str], str, str | None]:
    attempts = ("metal", "cpu") if requested_device == "auto" else (requested_device,)
    fallback_reason = None
    output_json = output_base.with_suffix(".json")
    for index, device in enumerate(attempts):
        output_json.unlink(missing_ok=True)
        command = whisper_command(
            whisper_cli=whisper_cli,
            model_path=model_path,
            wav_path=wav_path,
            output_base=output_base,
            language=language,
            threads=threads,
            device=device,
        )
        try:
            completed = subprocess.run(
                command,
                check=True,
                capture_output=True,
                text=True,
            )
            if not output_json.is_file() or output_json.stat().st_size == 0:
                raise RuntimeError("whisper.cpp did not produce a non-empty JSON output")
            return completed, device, fallback_reason
        except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
            if index + 1 >= len(attempts):
                raise
            return_code = getattr(error, "returncode", None)
            fallback_reason = (
                f"{type(error).__name__}"
                + (f"(returncode={return_code})" if return_code is not None else "")
            )
    raise AssertionError("unreachable")


def transcribe_window(
    *,
    whisper_cli: Path,
    ffmpeg: Path,
    model_path: Path,
    audio_path: Path,
    start: float,
    end: float,
    work_dir: Path,
    language: str,
    threads: int,
    requested_device: str,
) -> dict[str, Any]:
    wav_path = work_dir / "window.wav"
    output_base = work_dir / "whisper"
    subprocess.run(
        [
            str(ffmpeg),
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{start:.3f}",
            "-t",
            f"{end - start:.3f}",
            "-i",
            str(audio_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            "-y",
            str(wav_path),
        ],
        check=True,
    )
    started = time.perf_counter()
    completed, device, fallback_reason = run_whisper_cli(
        whisper_cli=whisper_cli,
        model_path=model_path,
        wav_path=wav_path,
        output_base=output_base,
        language=language,
        threads=threads,
        requested_device=requested_device,
    )
    elapsed = time.perf_counter() - started
    output_json = output_base.with_suffix(".json")
    payload = load_json(output_json)
    segments = []
    for item in payload.get("transcription", []):
        offsets = item.get("offsets", {})
        relative_start = float(offsets.get("from", 0)) / 1000
        relative_end = float(offsets.get("to", 0)) / 1000
        segments.append(
            {
                "start_seconds": round(start + relative_start, 3),
                "end_seconds": round(start + relative_end, 3),
                "text": str(item.get("text") or "").strip(),
            }
        )
    return {
        "start_seconds": round(start, 3),
        "end_seconds": round(end, 3),
        "elapsed_seconds": round(elapsed, 3),
        "rtf": round(elapsed / (end - start), 6),
        "text": "".join(item["text"] for item in segments),
        "segments": segments,
        "stderr_tail": completed.stderr[-1000:],
        "device": device,
        "fallback_reason": fallback_reason,
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Run whisper.cpp on disputed and sampled transcript windows, "
            "using Metal first with safe CPU fallback by default."
        )
    )
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument("--raw", type=Path, required=True)
    parser.add_argument("--review-asr", type=Path, required=True)
    parser.add_argument("--comparison", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--whisper-cli", type=Path, default=Path("/opt/homebrew/bin/whisper-cli"))
    parser.add_argument("--ffmpeg", type=Path, default=Path("/opt/homebrew/bin/ffmpeg"))
    parser.add_argument(
        "--model",
        type=Path,
        default=Path(
            "models/whisper/ggml-large-v3-turbo.bin"
        ),
    )
    parser.add_argument("--language", default="zh")
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--device", choices=("auto", "metal", "cpu"), default="auto")
    parser.add_argument(
        "--padding-seconds",
        type=float,
        default=DEFAULT_PADDING_SECONDS,
    )
    parser.add_argument(
        "--sample-seconds",
        type=float,
        default=DEFAULT_SAMPLE_SECONDS,
    )
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    managed_root = args.raw.expanduser().resolve(strict=False).parent.parent
    raw_path = ensure_managed_path(args.raw, managed_root, label="raw transcript")
    review_path = ensure_managed_path(
        args.review_asr,
        managed_root,
        label="review ASR evidence",
    )
    comparison_path = ensure_managed_path(
        args.comparison,
        managed_root,
        label="comparison evidence",
    )
    output_path = ensure_managed_path(args.output, managed_root, label="targeted evidence output")

    raw = load_json(raw_path)
    review_asr = load_json(review_path)
    comparison = load_json(comparison_path)
    audio_sha256 = str(raw["audio_sha256"])
    if audio_sha256 != review_asr.get("audio_sha256"):
        raise SystemExit("Audio hash mismatch between ASR evidence files.")
    if int(raw["episode_id"]) != args.episode_id:
        raise SystemExit("Episode ID does not match raw transcript.")

    model_path = args.model.resolve()
    settings = {
        "requested_device": args.device,
        "language": args.language,
        "threads": args.threads,
        "padding_seconds": args.padding_seconds,
        "sample_seconds": args.sample_seconds,
    }
    if not args.force and valid_existing(
        output_path,
        audio_sha256,
        model_path,
        settings,
    ):
        print(f"reuse {args.output.resolve()}")
        return

    duration = float(raw["audio_duration_seconds"])
    windows = merge_windows(
        comparison,
        duration,
        args.padding_seconds,
        args.sample_seconds,
    )
    stored_audio_path = str(review_asr.get("audio_path") or raw.get("audio_path") or "")
    audio_path = resolve_managed_artifact_path(
        stored_audio_path,
        managed_root,
        fallback_path=managed_root / "audio" / Path(stored_audio_path).name,
        label="audio artifact",
    )
    if not windows:
        raise SystemExit("No windows selected.")

    results = []
    total_elapsed = 0.0
    effective_device = args.device
    for index, (start, end, reasons) in enumerate(windows, start=1):
        print(
            f"[{index}/{len(windows)}] {start:.1f}-{end:.1f}s ({', '.join(reasons)})",
            flush=True,
        )
        with tempfile.TemporaryDirectory(prefix=f"pnlab-review-{args.episode_id}-") as temp:
            result = transcribe_window(
                whisper_cli=args.whisper_cli.resolve(),
                ffmpeg=args.ffmpeg.resolve(),
                model_path=model_path,
                audio_path=audio_path,
                start=start,
                end=end,
                work_dir=Path(temp),
                language=args.language,
                threads=args.threads,
                requested_device=effective_device,
            )
        if effective_device == "auto":
            effective_device = str(result["device"])
        result["reasons"] = reasons
        total_elapsed += float(result["elapsed_seconds"])
        results.append(result)

    reviewed_seconds = sum(
        float(item["end_seconds"]) - float(item["start_seconds"]) for item in results
    )
    payload = {
        "policy_version": POLICY_VERSION,
        "episode_id": args.episode_id,
        "audio_path": str(audio_path),
        "audio_sha256": audio_sha256,
        "audio_duration_seconds": duration,
        "model_path": str(model_path),
        "backend": "whisper.cpp",
        "requested_device": args.device,
        "device": (
            next(iter({str(item["device"]) for item in results}))
            if len({str(item["device"]) for item in results}) == 1
            else "mixed"
        ),
        "devices_used": sorted({str(item["device"]) for item in results}),
        "fallback_count": sum(
            1 for item in results if item.get("fallback_reason") is not None
        ),
        "settings": settings,
        "language": args.language,
        "threads": args.threads,
        "generated_at": now_iso(),
        "source_comparison": str(comparison_path),
        "reviewed_seconds": round(reviewed_seconds, 3),
        "coverage_ratio": round(reviewed_seconds / duration, 6),
        "elapsed_seconds": round(total_elapsed, 3),
        "windows": results,
    }
    atomic_write_json(output_path, payload, managed_root=managed_root)
    print(
        f"wrote {output_path} "
        f"(windows={len(results)}, coverage={payload['coverage_ratio']:.1%})"
    )


if __name__ == "__main__":
    main()
