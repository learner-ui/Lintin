"""Managed-path validation and immutable artifact snapshots."""

from __future__ import annotations

import hashlib
from collections.abc import Mapping
from pathlib import Path


def validate_managed_path(root: Path, path: Path) -> Path:
    resolved_root = root.expanduser().resolve()
    resolved_path = path.expanduser().resolve(strict=False)
    try:
        resolved_path.relative_to(resolved_root)
    except ValueError as exc:
        raise ValueError(f"path escapes managed root: {path}") from exc
    return resolved_path


def managed_path(root: Path, relative: str | Path) -> Path:
    return validate_managed_path(root, root / relative)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def snapshot_hashes(paths: Mapping[str, Path]) -> dict[str, str]:
    return {name: sha256_file(path) for name, path in paths.items()}
