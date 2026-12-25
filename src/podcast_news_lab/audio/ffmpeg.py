from __future__ import annotations

import subprocess
from pathlib import Path


class FFmpegError(RuntimeError):
    """FFmpeg command failed."""


def run_ffmpeg(arguments: list[str]) -> None:
    completed = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *arguments],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise FFmpegError(completed.stderr.strip() or "ffmpeg failed")


def extract_clip(
    source: Path,
    target: Path,
    start_seconds: float,
    duration_seconds: float,
    *,
    sample_rate: int = 16000,
    mono: bool = True,
    bitrate: str = "48k",
) -> Path:
    target.parent.mkdir(parents=True, exist_ok=True)
    arguments = [
        "-ss",
        f"{start_seconds:.3f}",
        "-t",
        f"{duration_seconds:.3f}",
        "-i",
        str(source),
        "-vn",
    ]
    if mono:
        arguments.extend(["-ac", "1"])
    arguments.extend(["-ar", str(sample_rate), "-b:a", bitrate, str(target)])
    run_ffmpeg(arguments)
    return target
