from __future__ import annotations

import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

from podcast_news_lab.audio.ffmpeg import extract_clip
from podcast_news_lab.download.integrity import probe_audio

SILENCE_START = re.compile(r"silence_start:\s*(?P<seconds>\d+(?:\.\d+)?)")
SILENCE_END = re.compile(r"silence_end:\s*(?P<seconds>\d+(?:\.\d+)?)")


@dataclass(frozen=True)
class AudioChunk:
    path: Path
    start_seconds: float
    end_seconds: float


def detect_silence_midpoints(path: Path, minimum_duration: float = 0.6) -> list[float]:
    completed = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-i",
            str(path),
            "-af",
            f"silencedetect=noise=-35dB:d={minimum_duration}",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    starts = [float(match.group("seconds")) for match in SILENCE_START.finditer(completed.stderr)]
    ends = [float(match.group("seconds")) for match in SILENCE_END.finditer(completed.stderr)]
    return [(start + end) / 2 for start, end in zip(starts, ends, strict=False) if end > start]


def choose_boundaries(
    duration_seconds: float,
    silence_midpoints: list[float],
    target_seconds: float = 600,
    search_window_seconds: float = 45,
) -> list[float]:
    boundaries = [0.0]
    target = target_seconds
    while target < duration_seconds:
        candidates = [
            point
            for point in silence_midpoints
            if abs(point - target) <= search_window_seconds and point > boundaries[-1] + 60
        ]
        boundary = min(candidates, key=lambda point: abs(point - target)) if candidates else target
        boundaries.append(boundary)
        target = boundary + target_seconds
    boundaries.append(duration_seconds)
    return boundaries


def make_cloud_chunks(
    source: Path,
    output_dir: Path,
    target_seconds: float = 600,
    overlap_seconds: float = 1.0,
) -> list[AudioChunk]:
    duration = probe_audio(source).duration_seconds
    silence_points = detect_silence_midpoints(source)
    boundaries = choose_boundaries(duration, silence_points, target_seconds)
    chunks: list[AudioChunk] = []
    for index, (left, right) in enumerate(zip(boundaries, boundaries[1:], strict=True)):
        start = max(0.0, left - (overlap_seconds if index else 0))
        end = min(duration, right + (overlap_seconds if index < len(boundaries) - 2 else 0))
        target = output_dir / f"chunk-{index:04d}.m4a"
        extract_clip(source, target, start, end - start)
        chunks.append(AudioChunk(target, start, end))
    return chunks
