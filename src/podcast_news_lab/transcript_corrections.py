from __future__ import annotations

import json
from pathlib import Path
from typing import Any


class CorrectionRulesError(ValueError):
    """Raised when controlled transcript-correction data is not well formed."""


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise CorrectionRulesError(f"duplicate JSON key: {key}")
        result[key] = value
    return result


def _read_json(path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(
            path.read_text(encoding="utf-8"),
            object_pairs_hook=_reject_duplicate_keys,
        )
    except FileNotFoundError as exc:
        raise CorrectionRulesError(f"correction rules file is missing: {path}") from exc
    except json.JSONDecodeError as exc:
        raise CorrectionRulesError(f"invalid correction rules JSON: {path}: {exc}") from exc
    if not isinstance(payload, dict):
        raise CorrectionRulesError(f"correction rules must be an object: {path}")
    if payload.get("schema_version") != 1:
        raise CorrectionRulesError(f"unsupported correction rules schema: {path}")
    return payload


def _replacement_map(payload: dict[str, Any], *, path: Path) -> dict[str, str]:
    raw = payload.get("replacements")
    if not isinstance(raw, dict):
        raise CorrectionRulesError(f"replacements must be an object: {path}")
    replacements: dict[str, str] = {}
    for source, target in raw.items():
        if not isinstance(source, str) or not source:
            raise CorrectionRulesError(f"replacement source must be non-empty text: {path}")
        if not isinstance(target, str):
            raise CorrectionRulesError(f"replacement target must be text: {path}")
        replacements[source] = target
    return replacements


def load_correction_rules(
    root: Path,
) -> tuple[dict[str, str], dict[int, dict[str, str]]]:
    """Load ordered global and per-episode replacement facts from a rules root."""
    root = root.expanduser().resolve()
    global_path = root / "global.json"
    global_replacements = _replacement_map(_read_json(global_path), path=global_path)
    episodes_root = root / "episodes"
    if not episodes_root.is_dir():
        raise CorrectionRulesError(f"episode correction directory is missing: {episodes_root}")

    index_path = episodes_root / "index.json"
    index_payload = _read_json(index_path)
    raw_order = index_payload.get("episode_ids")
    if not isinstance(raw_order, list) or not raw_order:
        raise CorrectionRulesError(f"episode_ids must be a non-empty array: {index_path}")
    order: list[int] = []
    for value in raw_order:
        if not isinstance(value, int) or value < 1 or value in order:
            raise CorrectionRulesError(
                f"episode_ids must contain unique positive integers: {index_path}"
            )
        order.append(value)

    episode_replacements: dict[int, dict[str, str]] = {}
    episode_paths = {
        int(path.stem): path
        for path in episodes_root.glob("*.json")
        if path.name != "index.json" and path.stem.isdigit()
    }
    if set(episode_paths) != set(order):
        raise CorrectionRulesError(f"episode index does not match correction files: {index_path}")
    for episode_id in order:
        path = episode_paths[episode_id]
        payload = _read_json(path)
        if payload.get("episode_id") != episode_id:
            raise CorrectionRulesError(f"episode_id does not match filename: {path}")
        episode_replacements[episode_id] = _replacement_map(payload, path=path)
    return global_replacements, episode_replacements
