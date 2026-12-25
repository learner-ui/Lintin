from __future__ import annotations

import argparse
import json
import sqlite3
import time
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.asr.local_backend import MLXWhisperBackend

try:
    from transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        resolve_managed_artifact_path,
        sha256_file,
    )
except ModuleNotFoundError:  # support imports from the repository root
    from scripts.transcript_review_artifacts import (
        atomic_write_json,
        ensure_managed_path,
        resolve_managed_artifact_path,
        sha256_file,
    )


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def load_rows(database: Path, start_id: int, end_id: int) -> list[sqlite3.Row]:
    connection = sqlite3.connect(database)
    connection.row_factory = sqlite3.Row
    try:
        return connection.execute(
            """
            SELECT
                e.id,
                e.episode_key,
                e.title,
                e.description,
                e.duration_seconds,
                a.path AS audio_path,
                a.sha256 AS audio_sha256
            FROM episodes e
            JOIN artifacts a ON a.episode_id = e.id AND a.kind = 'audio'
            WHERE e.id BETWEEN ? AND ? AND a.status = 'succeeded'
            ORDER BY e.id
            """,
            (start_id, end_id),
        ).fetchall()
    finally:
        connection.close()


def valid_existing(path: Path, audio_sha256: str | None, model: str) -> bool:
    if not path.is_file() or path.stat().st_size == 0:
        return False
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return False
    return bool(
        payload.get("audio_sha256") == audio_sha256
        and payload.get("asr", {}).get("model") == model
        and payload.get("asr", {}).get("parameters", {}).get("metadata_prompt") is False
        and payload.get("text")
        and payload.get("segments")
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Generate a resumable, unprompted local-ASR evidence pass "
            "for transcript review."
        )
    )
    parser.add_argument("--database", type=Path, default=Path("data/podcast-news-lab.sqlite3"))
    parser.add_argument(
        "--data-root",
        type=Path,
        help="Managed artifact root; defaults to the database parent directory.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=Path("data/reports/transcript-reviews/evidence/mlx-unprompted"),
    )
    parser.add_argument("--start-id", type=int, required=True)
    parser.add_argument("--end-id", type=int, required=True)
    parser.add_argument("--language", default="zh")
    parser.add_argument("--model", default="mlx-community/whisper-large-v3-turbo")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    database = args.database.resolve()
    managed_root = (
        args.data_root.expanduser().resolve(strict=False)
        if args.data_root is not None
        else database.parent
    )
    output_dir = ensure_managed_path(
        args.output_dir,
        managed_root,
        label="evidence output",
    )
    rows = load_rows(database, args.start_id, args.end_id)
    if not rows:
        raise SystemExit("No succeeded audio artifacts found in the requested episode range.")

    backend = MLXWhisperBackend(args.model)
    succeeded = 0
    skipped = 0
    failed = 0

    for position, row in enumerate(rows, start=1):
        episode_id = int(row["id"])
        output_path = output_dir / f"{episode_id}.json"
        expected_sha256 = row["audio_sha256"]
        if not args.force and valid_existing(output_path, expected_sha256, args.model):
            skipped += 1
            print(f"[{position}/{len(rows)}] episode {episode_id}: reuse {output_path}", flush=True)
            continue

        stored_audio_path = str(row["audio_path"] or "")
        try:
            audio_path = resolve_managed_artifact_path(
                stored_audio_path,
                managed_root,
                fallback_path=managed_root / "audio" / Path(stored_audio_path).name,
                label="audio artifact",
            )
        except (FileNotFoundError, ValueError) as exc:
            failed += 1
            print(
                f"[{position}/{len(rows)}] episode {episode_id}: missing audio: {exc}",
                flush=True,
            )
            continue

        actual_sha256 = sha256_file(audio_path)
        if expected_sha256 and actual_sha256 != expected_sha256:
            failed += 1
            print(
                f"[{position}/{len(rows)}] episode {episode_id}: audio hash mismatch",
                flush=True,
            )
            continue

        started_at = now_iso()
        started = time.perf_counter()
        print(f"[{position}/{len(rows)}] episode {episode_id}: transcribing", flush=True)
        try:
            result = backend.transcribe(audio_path, args.language, initial_prompt=None)
        except Exception as exc:  # noqa: BLE001 - preserve batch progress per episode
            failed += 1
            print(
                f"[{position}/{len(rows)}] episode {episode_id}: failed: "
                f"{type(exc).__name__}: {exc}",
                flush=True,
            )
            continue

        elapsed_seconds = time.perf_counter() - started
        audio_duration = float(row["duration_seconds"] or 0)
        if audio_duration <= 0 and result.segments:
            audio_duration = result.segments[-1].end_seconds
        payload = {
            "episode_id": episode_id,
            "episode_key": row["episode_key"],
            "title": row["title"],
            "audio_path": str(audio_path),
            "audio_sha256": actual_sha256,
            "audio_duration_seconds": audio_duration,
            "asr": {
                "backend": result.backend,
                "model": result.model,
                "version": result.model_version,
                "parameters": {
                    "language": args.language,
                    "metadata_prompt": False,
                    "word_timestamps": True,
                    "purpose": "independent local evidence for verbatim transcript review",
                },
            },
            "transcription_started_at": started_at,
            "transcription_completed_at": now_iso(),
            "elapsed_seconds": round(elapsed_seconds, 3),
            "rtf": round(elapsed_seconds / audio_duration, 6) if audio_duration > 0 else None,
            "timestamp_origin": result.timestamp_origin,
            "detected_language": result.language,
            "text": result.text,
            "segments": [segment.model_dump() for segment in result.segments],
        }
        atomic_write_json(output_path, payload, managed_root=managed_root)
        succeeded += 1
        print(
            f"[{position}/{len(rows)}] episode {episode_id}: wrote {output_path} "
            f"(elapsed={elapsed_seconds:.1f}s, rtf={payload['rtf']})",
            flush=True,
        )

    print(
        f"done: succeeded={succeeded} reused={skipped} failed={failed} total={len(rows)}",
        flush=True,
    )
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
