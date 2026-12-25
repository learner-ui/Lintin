from __future__ import annotations

import argparse
import difflib
import json
import re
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


def normalize(text: str) -> str:
    return re.sub(r"[\W_]+", "", text, flags=re.UNICODE).casefold()


def load_segments(path: Path) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    payload = load_json(path)
    segments = [
        {
            "start": float(item["start_seconds"]),
            "end": float(item["end_seconds"]),
            "text": str(item["text"]).strip(),
            "confidence": item.get("confidence"),
        }
        for item in payload["segments"]
        if str(item.get("text") or "").strip()
    ]
    return payload, segments


def text_in_window(segments: list[dict[str, Any]], start: float, end: float) -> str:
    return "".join(
        str(item["text"])
        for item in segments
        if float(item["end"]) > start and float(item["start"]) < end
    )


def latin_or_numeric(text: str) -> bool:
    return bool(re.search(r"[A-Za-z]|\d", text))


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Compare prompted and unprompted MLX Whisper evidence in fixed windows."
    )
    parser.add_argument("--raw", type=Path, required=True)
    parser.add_argument("--review-asr", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--window-seconds", type=float, default=20)
    parser.add_argument("--flag-below", type=float, default=0.94)
    args = parser.parse_args()

    managed_root = args.raw.expanduser().resolve(strict=False).parent.parent
    raw_path = ensure_managed_path(args.raw, managed_root, label="raw transcript")
    review_path = ensure_managed_path(
        args.review_asr,
        managed_root,
        label="review ASR evidence",
    )
    output_path = ensure_managed_path(args.output, managed_root, label="comparison output")

    raw_payload, prompted = load_segments(raw_path)
    review_payload, unprompted = load_segments(review_path)
    if raw_payload.get("audio_sha256") != review_payload.get("audio_sha256"):
        raise SystemExit("Audio hash mismatch between the two ASR passes.")

    duration = max(prompted[-1]["end"], unprompted[-1]["end"])
    windows: list[dict[str, Any]] = []
    cursor = 0.0
    while cursor < duration:
        end = min(duration, cursor + args.window_seconds)
        left = text_in_window(prompted, cursor, end)
        right = text_in_window(unprompted, cursor, end)
        score = difflib.SequenceMatcher(
            None,
            normalize(left),
            normalize(right),
            autojunk=False,
        ).ratio()
        reasons: list[str] = []
        if score < args.flag_below:
            reasons.append("local_asr_disagreement")
        if latin_or_numeric(left + right):
            reasons.append("name_number_or_mixed_language")
        windows.append(
            {
                "start_seconds": round(cursor, 3),
                "end_seconds": round(end, 3),
                "prompted_text": left,
                "unprompted_text": right,
                "similarity_ratio": round(score, 6),
                "review_reasons": reasons,
                "decision": "NEEDS_REVIEW" if reasons else "AGREES_TEXTUALLY",
            }
        )
        cursor = end

    flagged = [item for item in windows if item["decision"] == "NEEDS_REVIEW"]
    payload = {
        "episode_id": raw_payload.get("episode_id"),
        "audio_sha256": raw_payload.get("audio_sha256"),
        "prompted_asr": str(raw_path),
        "unprompted_asr": str(review_path),
        "warning": (
            "Agreement between two decodes is supporting evidence, "
            "not proof that the audio was transcribed correctly."
        ),
        "window_seconds": args.window_seconds,
        "window_count": len(windows),
        "flagged_window_count": len(flagged),
        "minimum_similarity_ratio": min(
            (item["similarity_ratio"] for item in windows),
            default=None,
        ),
        "flagged_windows": flagged,
        "unflagged_sampling_windows": [
            windows[0] if windows else None,
            windows[len(windows) // 2] if windows else None,
            windows[-1] if windows else None,
        ],
    }
    payload["unflagged_sampling_windows"] = [
        item for item in payload["unflagged_sampling_windows"] if item is not None
    ]
    atomic_write_json(output_path, payload, managed_root=managed_root)
    print(
        json.dumps(
            {
                "output": str(output_path),
                "episode_id": payload["episode_id"],
                "window_count": payload["window_count"],
                "flagged_window_count": payload["flagged_window_count"],
                "minimum_similarity_ratio": payload["minimum_similarity_ratio"],
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
