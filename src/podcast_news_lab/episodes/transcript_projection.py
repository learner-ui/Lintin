"""Pure transcript projections used by the Episode detail read model."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from podcast_news_lab.transcript_text import build_interval_speaker_lookup


def load_speaker_diarization(
    data_root: Path,
    episode_id: int,
    audio_sha256: str | None = None,
) -> dict[str, Any] | None:
    """Load a derived speaker timeline without mutating transcript artifacts."""
    path = data_root / "diarization" / f"{episode_id}.speaker-turns.json"
    if not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if payload.get("schema_version") != "speaker-diarization-v1":
        return None
    if int(payload.get("episode_id") or 0) != episode_id:
        return None
    input_sha = str((payload.get("input") or {}).get("audio_sha256") or "")
    if audio_sha256 and input_sha and input_sha != audio_sha256:
        return None

    names = {
        str(item.get("speaker_id") or ""): str(item.get("display_name") or "").strip()
        for item in payload.get("speakers") or []
        if item.get("speaker_id") and item.get("display_name")
    }
    turns: list[dict[str, Any]] = []
    for item in payload.get("segments") or []:
        try:
            start = float(item["start_seconds"])
            end = float(item["end_seconds"])
        except (KeyError, TypeError, ValueError):
            continue
        speaker_id = str(item.get("speaker_id") or "")
        speaker = names.get(speaker_id)
        if not speaker or start < 0 or end <= start:
            continue
        turns.append(
            {
                "speaker_id": speaker_id,
                "speaker": speaker,
                "start_seconds": start,
                "end_seconds": end,
            }
        )
    if not turns:
        return None
    turns.sort(key=lambda item: (item["start_seconds"], item["end_seconds"]))
    return {
        "generated_at": payload.get("generated_at"),
        "engine": payload.get("engine") or {},
        "mapping": payload.get("mapping") or {},
        "speakers": payload.get("speakers") or [],
        "segment_count": len(turns),
        "turns": turns,
    }


def build_segment_transcript_sentences(
    segments: list[dict[str, Any]],
    speaker_turns: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Expose an unreviewed local draft one ASR phrase at a time for playback."""
    turn_lookup = build_interval_speaker_lookup(speaker_turns)
    result: list[dict[str, Any]] = []
    for segment in segments:
        text = str(segment.get("text") or "").strip()
        if not text:
            continue
        start_seconds = float(segment["start_seconds"])
        end_seconds = max(start_seconds + 0.05, float(segment["end_seconds"]))
        result.append(
            {
                "id": len(result) + 1,
                "start_seconds": round(start_seconds, 3),
                "end_seconds": round(end_seconds, 3),
                "text": text,
                "speaker": turn_lookup(start_seconds, end_seconds) or segment.get("speaker"),
                "kind": "sentence",
                "source": "transcript_raw",
            }
        )
    return result
