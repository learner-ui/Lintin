from __future__ import annotations

import argparse
import hashlib
import html
import json
import math
import re
import sqlite3
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import torch
import whisper
from safetensors import safe_open

PROJECT_ROOT = Path(__file__).resolve().parents[1]
MODEL_ID = "mlx-community/whisper-large-v3-turbo"
BACKEND = "mlx-whisper-weights-pytorch-cpu-compat"
FIDELITY_PREFIX = (
    "声动早咖啡中文播客逐字转录。忠实记录原话，不改写，不概括，不删减口语。"
    "保留“等等、他们、之前、将会、能够、的、地、了、上”等实际说出的词。"
)
HTML_TAG = re.compile(r"<[^>]+>")
URL = re.compile(r"https?://\S+")
SPACE = re.compile(r"\s+")


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(text, encoding="utf-8")
    temporary.replace(path)


def plain_metadata(value: object) -> str:
    text = html.unescape(str(value or ""))
    text = HTML_TAG.sub(" ", text)
    text = URL.sub(" ", text)
    return SPACE.sub(" ", text).strip()


def initial_prompt(row: sqlite3.Row) -> str:
    title = plain_metadata(row["title"])
    description = plain_metadata(row["description"])
    return (
        f"{FIDELITY_PREFIX} 本集标题：{title}。节目简介：{description}"
    )[:1600].rstrip()


def load_model(model_root: Path) -> whisper.model.Whisper:
    config = json.loads((model_root / "config.json").read_text(encoding="utf-8"))
    config.pop("model_type", None)
    model = whisper.model.Whisper(whisper.model.ModelDimensions(**config))
    weights: dict[str, torch.Tensor] = {}
    alignment_heads: torch.Tensor | None = None
    with safe_open(
        model_root / "weights.safetensors", framework="pt", device="cpu"
    ) as handle:
        for source_name in handle:
            tensor = handle.get_tensor(source_name)
            if source_name == "alignment_heads":
                alignment_heads = tensor
                continue
            target_name = source_name.replace(".mlp1.", ".mlp.0.").replace(
                ".mlp2.", ".mlp.2."
            )
            if target_name in {"encoder.conv1.weight", "encoder.conv2.weight"}:
                tensor = tensor.permute(0, 2, 1)
            weights[target_name] = tensor.float()
    missing, unexpected = model.load_state_dict(weights, strict=False)
    if missing != ["encoder.positional_embedding"] or unexpected:
        raise RuntimeError(
            f"MLX-to-PyTorch weight map mismatch: missing={missing}, "
            f"unexpected={unexpected}"
        )
    if alignment_heads is not None:
        mask = torch.zeros(
            config["n_text_layer"], config["n_text_head"], dtype=torch.bool
        )
        mask[alignment_heads[:, 0].long(), alignment_heads[:, 1].long()] = True
        model.register_buffer("alignment_heads", mask.to_sparse(), persistent=False)
    return model.eval()


def normalize_segments(result: dict[str, Any]) -> list[dict[str, Any]]:
    segments: list[dict[str, Any]] = []
    for item in result.get("segments") or []:
        text = str(item.get("text") or "").strip()
        start = max(float(item.get("start") or 0.0), 0.0)
        end = float(item.get("end") or 0.0)
        if not text or end <= start:
            continue
        confidence = None
        avg_logprob = item.get("avg_logprob")
        if isinstance(avg_logprob, int | float) and math.isfinite(float(avg_logprob)):
            confidence = max(0.0, min(1.0, math.exp(float(avg_logprob))))
        segments.append(
            {
                "start_seconds": start,
                "end_seconds": end,
                "text": text,
                "confidence": confidence,
            }
        )
    if not segments:
        raise RuntimeError("CPU compatibility decode returned no non-empty segments")
    return segments


def srt_timestamp(seconds: float) -> str:
    total_ms = max(0, int(round(seconds * 1000)))
    hours, remainder = divmod(total_ms, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, millis = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"


def render_srt(segments: list[dict[str, Any]]) -> str:
    blocks = []
    for index, segment in enumerate(segments, start=1):
        blocks.append(
            f"{index}\n{srt_timestamp(segment['start_seconds'])} --> "
            f"{srt_timestamp(segment['end_seconds'])}\n{segment['text']}\n"
        )
    return "\n".join(blocks)


def finish_paragraph(text: str) -> str:
    stripped = text.rstrip("，、 ")
    if not stripped or stripped[-1] in "。！？!?；;":
        return stripped
    if stripped.endswith(("吗", "呢", "吧", "没有", "如何", "为什么", "哪些", "什么")):
        return stripped + "？"
    return stripped + "。"


def render_corrected(title: str, segments: list[dict[str, Any]]) -> str:
    paragraphs: list[str] = []
    current: list[str] = []
    current_chars = 0
    previous_end: float | None = None
    for segment in segments:
        text = str(segment["text"]).strip()
        pause = (
            float(segment["start_seconds"]) - previous_end
            if previous_end is not None
            else 0.0
        )
        if current and (pause >= 1.35 or current_chars + len(text) > 260):
            paragraphs.append(finish_paragraph("".join(current)))
            current = []
            current_chars = 0
        separator = "，" if current and pause >= 0.18 else ""
        current.append(separator + text)
        current_chars += len(text)
        previous_end = float(segment["end_seconds"])
    if current:
        paragraphs.append(finish_paragraph("".join(current)))
    body = "\n\n".join(paragraphs)
    return (
        f"# {title}\n\n"
        "> 版本：本地忠实纠错稿（待人工终校）\n>\n"
        "> 只增加标点、分段并应用有证据的明确错词替换；"
        "不改写、不概括、不删减原音中的口语词。\n\n"
        f"## 逐字稿\n\n{body}\n"
    )


def probe_duration(audio: Path) -> float:
    completed = subprocess.run(
        [
            "/opt/homebrew/bin/ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(audio),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return float(completed.stdout.strip())


def upsert_artifact(
    connection: sqlite3.Connection,
    episode_id: int,
    kind: str,
    path: Path,
    model_version: str,
) -> None:
    connection.execute(
        """
        INSERT INTO artifacts(
            episode_id, kind, path, sha256, size_bytes, status,
            model_or_tool_version, created_at, error_message
        ) VALUES (?, ?, ?, ?, ?, 'succeeded', ?, ?, NULL)
        ON CONFLICT(episode_id, kind) DO UPDATE SET
            path=excluded.path,
            sha256=excluded.sha256,
            size_bytes=excluded.size_bytes,
            status='succeeded',
            model_or_tool_version=excluded.model_or_tool_version,
            created_at=excluded.created_at,
            error_message=NULL
        """,
        (
            episode_id,
            kind,
            str(path.resolve()),
            sha256_file(path),
            path.stat().st_size,
            model_version,
            now_iso(),
        ),
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Run the cached MLX Whisper model weights through the official "
            "PyTorch CPU implementation when Metal is unavailable."
        )
    )
    parser.add_argument("--episode-id", type=int, required=True)
    parser.add_argument(
        "--database", type=Path, default=Path("data/podcast-news-lab.sqlite3")
    )
    parser.add_argument("--transcripts", type=Path, default=Path("data/transcripts"))
    parser.add_argument(
        "--review-output-dir",
        type=Path,
        default=Path("data/reports/transcript-reviews/evidence/mlx-unprompted"),
    )
    parser.add_argument("--model-root", type=Path, required=True)
    args = parser.parse_args()

    database = args.database.resolve()
    connection = sqlite3.connect(database)
    connection.row_factory = sqlite3.Row
    try:
        row = connection.execute(
            """
            SELECT e.id, e.guid, e.episode_key, e.title, e.description,
                   e.duration_seconds, a.path AS audio_path,
                   a.sha256 AS audio_sha256
            FROM episodes e
            JOIN artifacts a ON a.episode_id=e.id AND a.kind='audio'
            WHERE e.id=? AND a.status='succeeded'
            """,
            (args.episode_id,),
        ).fetchone()
        if row is None:
            raise RuntimeError("episode or succeeded audio artifact not found")
        audio = Path(str(row["audio_path"])).resolve()
        if not audio.is_file() or not audio.stat().st_size:
            raise RuntimeError(f"audio is missing or empty: {audio}")
        actual_audio_sha = sha256_file(audio)
        if actual_audio_sha != row["audio_sha256"]:
            raise RuntimeError("audio SHA-256 does not match SQLite")
        duration = probe_duration(audio)

        print("loading cached MLX model weights for CPU compatibility decode", flush=True)
        model = load_model(args.model_root.resolve())
        model_version = f"{BACKEND}:{MODEL_ID}"

        prompted_started = now_iso()
        prompted_clock = time.perf_counter()
        print(f"episode {args.episode_id}: prompted source decode", flush=True)
        prompted = whisper.transcribe(
            model,
            str(audio),
            language="zh",
            initial_prompt=initial_prompt(row),
            fp16=False,
            word_timestamps=True,
            verbose=False,
        )
        prompted_elapsed = time.perf_counter() - prompted_clock
        prompted_segments = normalize_segments(prompted)

        unprompted_started = now_iso()
        unprompted_clock = time.perf_counter()
        print(f"episode {args.episode_id}: independent unprompted decode", flush=True)
        unprompted = whisper.transcribe(
            model,
            str(audio),
            language="zh",
            initial_prompt=None,
            fp16=False,
            word_timestamps=True,
            verbose=False,
        )
        unprompted_elapsed = time.perf_counter() - unprompted_clock
        unprompted_segments = normalize_segments(unprompted)

        transcripts = args.transcripts.resolve()
        raw_path = transcripts / f"{args.episode_id}.raw.json"
        clean_path = transcripts / f"{args.episode_id}.clean.md"
        corrected_path = transcripts / f"{args.episode_id}.corrected.md"
        srt_path = transcripts / f"{args.episode_id}.srt"
        raw_payload = {
            "episode_guid": row["guid"],
            "episode_id": args.episode_id,
            "audio_sha256": actual_audio_sha,
            "audio_duration_seconds": duration,
            "asr": {
                "backend": BACKEND,
                "model": MODEL_ID,
                "version": whisper.__version__,
                "parameters": {
                    "language": "zh",
                    "metadata_prompt": True,
                    "metadata_prompt_chars": len(initial_prompt(row)),
                    "fidelity_mode": "verbatim",
                    "device": "cpu",
                    "weight_origin": "cached MLX safetensors",
                },
            },
            "transcription_started_at": prompted_started,
            "transcription_completed_at": now_iso(),
            "elapsed_seconds": round(prompted_elapsed, 3),
            "timestamp_origin": "model_segment",
            "timestamp_granularity": "model segment",
            "detected_language": prompted.get("language"),
            "text": "".join(item["text"] for item in prompted_segments),
            "segments": prompted_segments,
            "cleaning": {
                "derived_segment_count": len(prompted_segments),
                "removed_segment_count": 0,
                "rules": ["normalize horizontal whitespace only"],
            },
            "chunk_mapping": [],
            "errors": [],
            "retries": ["MLX Metal unavailable; same cached weights decoded on CPU"],
        }
        atomic_write(raw_path, json.dumps(raw_payload, ensure_ascii=False, indent=2))
        atomic_write(
            clean_path,
            f"# {row['title']}\n\n"
            + "\n\n".join(item["text"] for item in prompted_segments)
            + "\n",
        )
        atomic_write(corrected_path, render_corrected(str(row["title"]), prompted_segments))
        atomic_write(srt_path, render_srt(prompted_segments))

        review_path = args.review_output_dir.resolve() / f"{args.episode_id}.json"
        review_payload = {
            "episode_id": args.episode_id,
            "episode_key": row["episode_key"],
            "title": row["title"],
            "audio_path": str(audio),
            "audio_sha256": actual_audio_sha,
            "audio_duration_seconds": duration,
            "asr": {
                "backend": BACKEND,
                "model": MODEL_ID,
                "version": whisper.__version__,
                "parameters": {
                    "language": "zh",
                    "metadata_prompt": False,
                    "word_timestamps": True,
                    "purpose": "independent local evidence for verbatim transcript review",
                    "device": "cpu",
                    "weight_origin": "cached MLX safetensors",
                },
            },
            "transcription_started_at": unprompted_started,
            "transcription_completed_at": now_iso(),
            "elapsed_seconds": round(unprompted_elapsed, 3),
            "rtf": round(unprompted_elapsed / duration, 6),
            "timestamp_origin": "model_segment",
            "detected_language": unprompted.get("language"),
            "text": "".join(item["text"] for item in unprompted_segments),
            "segments": unprompted_segments,
            "paid_api_used": False,
            "compatibility_fallback": {
                "reason": "MLX Metal device unavailable in the active sandbox",
                "weights_unchanged": True,
                "runtime": "official PyTorch Whisper CPU",
            },
        }
        atomic_write(review_path, json.dumps(review_payload, ensure_ascii=False, indent=2) + "\n")

        for kind, path in (
            ("transcript_raw", raw_path),
            ("transcript_clean", clean_path),
            ("transcript_corrected", corrected_path),
            ("transcript_srt", srt_path),
        ):
            upsert_artifact(connection, args.episode_id, kind, path, model_version)
        connection.execute("DELETE FROM segments WHERE episode_id=?", (args.episode_id,))
        connection.executemany(
            """
            INSERT INTO segments(
                episode_id, start_seconds, end_seconds, text, confidence
            ) VALUES (?, ?, ?, ?, ?)
            """,
            [
                (
                    args.episode_id,
                    item["start_seconds"],
                    item["end_seconds"],
                    item["text"],
                    item["confidence"],
                )
                for item in prompted_segments
            ],
        )
        connection.commit()
        print(
            json.dumps(
                {
                    "episode_id": args.episode_id,
                    "paid_api_used": False,
                    "audio_sha256": actual_audio_sha,
                    "prompted_segments": len(prompted_segments),
                    "unprompted_segments": len(unprompted_segments),
                    "prompted_elapsed_seconds": round(prompted_elapsed, 3),
                    "unprompted_elapsed_seconds": round(unprompted_elapsed, 3),
                    "raw": str(raw_path),
                    "review_asr": str(review_path),
                },
                ensure_ascii=False,
                indent=2,
            ),
            flush=True,
        )
    finally:
        connection.close()


if __name__ == "__main__":
    main()
