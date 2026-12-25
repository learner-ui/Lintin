from __future__ import annotations

import argparse
import hashlib
import json
import platform
import resource
import sqlite3
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.asr.local_backend import MLXWhisperBackend
from podcast_news_lab.asr.prompting import build_initial_prompt


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


def load_episode(database: Path, episode_id: int) -> dict[str, Any]:
    uri = f"file:{database.resolve()}?mode=ro"
    with sqlite3.connect(uri, uri=True) as connection:
        connection.row_factory = sqlite3.Row
        row = connection.execute(
            """
            SELECT e.*, a.path AS audio_path, a.sha256 AS audio_sha256
            FROM episodes e
            JOIN artifacts a ON a.episode_id=e.id AND a.kind='audio'
            WHERE e.id=? AND a.status='succeeded'
            """,
            (episode_id,),
        ).fetchone()
    if row is None:
        raise ValueError(f"episode {episode_id} has no succeeded audio artifact")
    return dict(row)


def measured_pass(
    backend: MLXWhisperBackend,
    audio_path: Path,
    language: str,
    prompt: str | None,
) -> tuple[dict[str, Any], str]:
    started_at = now_iso()
    started = time.perf_counter()
    result = backend.transcribe(audio_path, language, prompt)
    elapsed = time.perf_counter() - started
    return (
        {
            "started_at": started_at,
            "completed_at": now_iso(),
            "elapsed_seconds": round(elapsed, 3),
            "text_chars": len(result.text),
            "text_sha256": sha256_text(result.text),
            "segment_count": len(result.segments),
            "detected_language": result.language,
        },
        result.model_version or "unknown",
    )


def peak_memory_mb() -> float:
    maximum = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS reports bytes; Linux reports KiB.
    divisor = 1024 * 1024 if platform.system() == "Darwin" else 1024
    return round(maximum / divisor, 1)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Benchmark prompted and independent MLX passes in one resident process."
    )
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument("--database", type=Path, default=Path("data/podcast-news-lab.sqlite3"))
    parser.add_argument("--model", default="mlx-community/whisper-large-v3-turbo")
    parser.add_argument("--language", default="zh")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    output = args.output.resolve()
    if output.exists() and not args.force:
        raise ValueError(f"refusing to overwrite existing benchmark: {output}")

    episode = load_episode(args.database.resolve(), args.episode_id)
    audio_path = Path(str(episode["audio_path"])).resolve()
    if not audio_path.is_file() or audio_path.stat().st_size == 0:
        raise ValueError(f"audio is missing or empty: {audio_path}")
    audio_sha256 = sha256_file(audio_path)
    if episode.get("audio_sha256") != audio_sha256:
        raise ValueError("audio hash does not match SQLite")

    duration = float(episode.get("duration_seconds") or 0)
    prompt = build_initial_prompt(episode)
    benchmark_started_at = now_iso()
    overall_started = time.perf_counter()
    backend = MLXWhisperBackend(args.model)
    prompted, model_version = measured_pass(
        backend,
        audio_path,
        args.language,
        prompt,
    )
    unprompted, _ = measured_pass(
        backend,
        audio_path,
        args.language,
        None,
    )
    total_elapsed = time.perf_counter() - overall_started
    for item in (prompted, unprompted):
        item["rtf"] = (
            round(float(item["elapsed_seconds"]) / duration, 6)
            if duration > 0
            else None
        )

    payload = {
        "benchmark_version": "mlx-resident-two-pass-v1",
        "episode_id": args.episode_id,
        "audio_path": str(audio_path),
        "audio_sha256": audio_sha256,
        "audio_duration_seconds": duration,
        "backend": "mlx-whisper",
        "model": args.model,
        "model_version": model_version,
        "language": args.language,
        "same_process": True,
        "prompt_chars": len(prompt),
        "started_at": benchmark_started_at,
        "completed_at": now_iso(),
        "passes": {
            "prompted": prompted,
            "independent_unprompted": unprompted,
        },
        "total_elapsed_seconds": round(total_elapsed, 3),
        "combined_rtf": round(total_elapsed / duration, 6) if duration > 0 else None,
        "peak_process_memory_mb": peak_memory_mb(),
        "paid_api_used": False,
        "official_artifacts_modified": False,
    }
    atomic_write_json(output, payload)
    print(json.dumps(payload, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
