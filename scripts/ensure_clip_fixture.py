#!/usr/bin/env python3
"""Repair the local UI-lab Clip fixture from its episode's real enclosure.

The fixture is deliberately sourced from the episode audio recorded in the
database.  This script fails when that source cannot be found; it never falls
back to a generated tone or to playing the full episode as a Clip.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATABASE = PROJECT_ROOT / "data" / "podcast-news-lab.sqlite3"
DEFAULT_DATA_ROOT = PROJECT_ROOT / "data"
FFPROBE = shutil.which("ffprobe") or "/opt/homebrew/bin/ffprobe"
FFMPEG = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"


def probe_duration(path: Path) -> float:
    result = subprocess.run(
        [
            FFPROBE,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        return 0.0
    try:
        return float(result.stdout.strip())
    except ValueError:
        return 0.0


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download_source(url: str, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="wb", dir=destination.parent, prefix=f".{destination.name}.", delete=False
    ) as handle:
        temporary = Path(handle.name)
        try:
            request = urllib.request.Request(
                url,
                headers={"User-Agent": "podcast-news-lab/ui-clip-fixture"},
            )
            with urllib.request.urlopen(request, timeout=120) as response:
                shutil.copyfileobj(response, handle, length=1024 * 1024)
            if temporary.stat().st_size == 0:
                raise RuntimeError(f"Downloaded source is empty: {url}")
            os.replace(temporary, destination)
        finally:
            temporary.unlink(missing_ok=True)


def trim_clip(source: Path, destination: Path, duration: float) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Keep an .m4a suffix so ffmpeg selects the same container as production.
    temporary = destination.with_name(f".{destination.stem}.part{destination.suffix}")
    temporary.unlink(missing_ok=True)
    result = subprocess.run(
        [
            FFMPEG,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            "0",
            "-t",
            f"{duration:.3f}",
            "-i",
            str(source),
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            "-y",
            str(temporary),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        temporary.unlink(missing_ok=True)
        raise RuntimeError(f"ffmpeg could not create Clip: {result.stderr[-1000:]}")
    os.replace(temporary, destination)


def ensure_fixture(
    database_path: Path,
    data_root: Path,
    episode_id: int,
    clip_seconds: float,
) -> dict[str, object]:
    database_path = database_path.expanduser().resolve()
    data_root = data_root.expanduser().resolve()
    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        episode = connection.execute(
            "SELECT id, enclosure_url FROM episodes WHERE id=?", (episode_id,)
        ).fetchone()
        artifact = connection.execute(
            "SELECT * FROM artifacts WHERE episode_id=? AND kind='audio' ORDER BY id DESC LIMIT 1",
            (episode_id,),
        ).fetchone()
        clip = connection.execute(
            "SELECT * FROM clips WHERE episode_id=? ORDER BY created_at ASC LIMIT 1",
            (episode_id,),
        ).fetchone()
        if episode is None:
            raise RuntimeError(f"Episode {episode_id} does not exist in {database_path}")
        source = Path(str(artifact["path"])).expanduser() if artifact else Path()
        source = source.resolve() if source else source
        source_origin = "existing artifact"
        if not source.is_file() or probe_duration(source) <= clip_seconds:
            enclosure_url = str(episode["enclosure_url"] or "").strip()
            if not enclosure_url:
                raise RuntimeError(f"Episode {episode_id} has no enclosure URL for a real fixture")
            source = data_root / "audio" / "ui-fixtures" / f"episode-{episode_id}.m4a"
            if not source.is_file() or probe_duration(source) <= clip_seconds:
                download_source(enclosure_url, source)
            source_origin = enclosure_url
        if probe_duration(source) <= clip_seconds:
            raise RuntimeError(f"Episode source is shorter than {clip_seconds:g}s: {source}")

        source_digest = sha256_file(source)
        if artifact is None:
            raise RuntimeError(f"Episode {episode_id} has no audio artifact row")
        connection.execute(
            """
            UPDATE artifacts
            SET path=?, sha256=?, size_bytes=?, status='succeeded', error_message=NULL
            WHERE id=?
            """,
            (str(source), source_digest, source.stat().st_size, artifact["id"]),
        )

        if clip is None:
            clip_id = f"ui-fixture-{episode_id}"
            title = "UI lab fixture"
            created_at = datetime.now(UTC).isoformat()
            connection.execute(
                """
                INSERT INTO clips(
                    id, episode_id, start_seconds, end_seconds, title,
                    path, status, created_at, error_message
                ) VALUES (?, ?, 0, ?, ?, ?, 'SUCCEEDED', ?, NULL)
                """,
                (clip_id, episode_id, clip_seconds, title, "", created_at),
            )
            clip = connection.execute("SELECT * FROM clips WHERE id=?", (clip_id,)).fetchone()
        clip_id = str(clip["id"])
        clip_path = data_root / "clips" / f"{episode_id}-{clip_id}.m4a"
        if not clip_path.is_file() or probe_duration(clip_path) <= 0:
            trim_clip(source, clip_path, clip_seconds)
        if probe_duration(clip_path) <= 0:
            raise RuntimeError(f"Generated Clip has no decodable duration: {clip_path}")
        connection.execute(
            """
            UPDATE clips
            SET start_seconds=0, end_seconds=?, path=?, status='SUCCEEDED', error_message=NULL
            WHERE id=?
            """,
            (clip_seconds, str(clip_path), clip_id),
        )
        connection.commit()
    return {
        "database": str(database_path),
        "episode_id": episode_id,
        "clip_id": clip_id,
        "source": str(source),
        "source_origin": source_origin,
        "source_sha256": source_digest,
        "clip": str(clip_path),
        "clip_duration_seconds": probe_duration(clip_path),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--episode-id", type=int, default=123)
    parser.add_argument("--clip-seconds", type=float, default=30.0)
    parser.add_argument("--database", type=Path, default=DEFAULT_DATABASE)
    parser.add_argument("--data-root", type=Path, default=DEFAULT_DATA_ROOT)
    args = parser.parse_args()
    result = ensure_fixture(args.database, args.data_root, args.episode_id, args.clip_seconds)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
