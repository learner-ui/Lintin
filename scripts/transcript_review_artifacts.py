"""Managed filesystem primitives shared by transcript-review CLIs.

This module deliberately contains only artifact-boundary mechanics: resolving
paths under an explicitly selected data root, hashing files, loading JSON and
publishing JSON atomically.  Review policy and heading decisions stay in their
own domain modules.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

__all__ = [
    "atomic_write_json",
    "ensure_managed_path",
    "load_json",
    "protected_hashes",
    "resolve_managed_artifact_path",
    "sha256_file",
    "sha256_text",
]


def ensure_managed_path(path: Path, managed_root: Path, *, label: str) -> Path:
    """Resolve a path and reject symlink/path traversal outside ``managed_root``."""

    root = managed_root.expanduser().resolve()
    resolved = path.expanduser().resolve(strict=False)
    if not resolved.is_relative_to(root):
        raise ValueError(
            f"{label} must stay inside managed data root {root}: {resolved}"
        )
    return resolved


def resolve_managed_artifact_path(
    stored_path: str | Path,
    managed_root: Path,
    *,
    fallback_path: Path,
    label: str,
) -> Path:
    """Resolve a DB artifact without reading outside the current data root.

    Artifact rows historically stored absolute paths, so a database copied to
    another machine can retain a stale path.  Prefer an existing path only
    when it resolves inside ``managed_root``; otherwise use the caller's
    current-root fallback.  A stale external path is never opened directly.
    """

    root = managed_root.expanduser().resolve()
    stored = Path(str(stored_path)).expanduser()
    candidates = [stored] if stored.is_absolute() else [root / stored, stored]
    for candidate in candidates:
        resolved = candidate.resolve(strict=False)
        if resolved.is_relative_to(root) and resolved.is_file():
            return resolved
    fallback = ensure_managed_path(fallback_path, root, label=label)
    if fallback.is_file():
        return fallback
    raise FileNotFoundError(
        f"{label} is missing under managed data root {root}: {fallback}"
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def protected_hashes(
    *,
    episode_id: int,
    transcripts: Path,
    audio_path: Path,
    managed_root: Path | None = None,
) -> dict[str, str]:
    """Hash immutable transcript and audio artifacts before/after a review."""

    paths = {
        "raw": transcripts / f"{episode_id}.raw.json",
        "clean": transcripts / f"{episode_id}.clean.md",
        "srt": transcripts / f"{episode_id}.srt",
        "audio": audio_path,
    }
    if managed_root is not None:
        for name, path in paths.items():
            paths[name] = ensure_managed_path(path, managed_root, label=name)
    return {name: sha256_file(path) for name, path in paths.items()}


def atomic_write_json(
    path: Path,
    payload: dict[str, Any],
    *,
    managed_root: Path | None = None,
) -> None:
    """Write JSON through a same-directory temporary file and clean failures."""

    target = (
        ensure_managed_path(path, managed_root, label="JSON output")
        if managed_root is not None
        else path.expanduser().resolve(strict=False)
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(target.suffix + ".tmp")
    try:
        temporary.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        temporary.replace(target)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))
