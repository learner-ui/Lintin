"""Bounded clip evidence identity and validated summary output."""

import hashlib
import json
from typing import Any


def summary_source(clip: dict[str, Any]) -> tuple[str, str]:
    source = json.dumps(
        {key: clip[key] for key in ("start_seconds", "end_seconds", "sentences")},
        ensure_ascii=False,
        sort_keys=True,
    )
    return source, hashlib.sha256(source.encode()).hexdigest()


def validate_clip_summary(output: dict[str, Any]) -> dict[str, Any]:
    title, points = output.get("title"), output.get("points")
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
        raise ValueError("Clip summary needs a nonempty title of at most 120 characters")
    if not isinstance(points, list) or not 1 <= len(points) <= 6:
        raise ValueError("Clip summary needs one to six points")
    if any(not isinstance(p, str) or not 1 <= len(p.strip()) <= 800 for p in points):
        raise ValueError("Clip summary points must be nonempty text of at most 800 characters")
    return {"title": title.strip(), "points": [point.strip() for point in points]}
