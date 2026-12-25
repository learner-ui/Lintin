from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

from podcast_news_lab.schemas import AudioProbe


class AudioIntegrityError(RuntimeError):
    """Downloaded file is not a decodable non-empty audio file."""


def sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def probe_audio(path: Path) -> AudioProbe:
    completed = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration,format_name",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise AudioIntegrityError(
            f"ffprobe failed for {path.name}: {completed.stderr.strip() or 'unknown error'}"
        )
    try:
        payload = json.loads(completed.stdout)
        duration = float(payload["format"]["duration"])
        format_name = payload["format"].get("format_name")
    except (KeyError, TypeError, ValueError, json.JSONDecodeError) as exc:
        raise AudioIntegrityError(f"ffprobe returned no valid duration for {path.name}") from exc
    size = path.stat().st_size
    if duration <= 0 or size <= 0:
        raise AudioIntegrityError(f"Audio is empty or has zero duration: {path.name}")
    return AudioProbe(
        path=path,
        duration_seconds=duration,
        size_bytes=size,
        format_name=format_name,
    )


def validate_existing(path: Path, expected_sha256: str | None = None) -> AudioProbe:
    probe = probe_audio(path)
    if expected_sha256 and sha256_file(path) != expected_sha256:
        raise AudioIntegrityError(f"SHA-256 mismatch for existing file: {path.name}")
    return probe
