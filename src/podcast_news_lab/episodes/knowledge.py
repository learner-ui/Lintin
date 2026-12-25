"""Pure knowledge-input projections used by episode AI workflows."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

DEFAULT_DATA_ROOT = Path(__file__).resolve().parents[2] / "data"


def knowledge_content_sections(sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Return real summary coverage sections, including headingless transcripts."""

    populated = [
        section
        for section in sections
        if any(str(paragraph).strip() for paragraph in section.get("paragraphs") or [])
    ]
    named = [section for section in populated if str(section.get("title")) != "开场"]
    if named:
        return named
    return [
        {
            **section,
            "title": "逐字稿正文"
            if str(section.get("title")) == "开场"
            else str(section.get("title") or "逐字稿正文"),
        }
        for section in populated
    ]


def extract_outline(
    episode_id: int,
    sections: list[dict[str, Any]],
    *,
    data_root: Path = DEFAULT_DATA_ROOT,
) -> list[dict[str, Any]]:
    """Build heading metadata and use audio audit timestamps when available."""

    audit_path = data_root / "reports" / "transcript-agent" / f"{episode_id}.all-heading-audit.json"
    by_heading: dict[str, tuple[float | None, float | None]] = {}
    if audit_path.is_file():
        try:
            audit = json.loads(audit_path.read_text(encoding="utf-8"))
            for decision in audit.get("decisions", []):
                evidence = decision.get("audio_evidence") or {}
                by_heading[str(decision.get("after") or decision.get("before") or "")] = (
                    evidence.get("start_seconds"),
                    evidence.get("end_seconds"),
                )
        except (OSError, json.JSONDecodeError):
            pass
    result = []
    for index, section in enumerate(sections):
        heading = str(section["title"])
        if heading == "开场":
            continue
        start, end = by_heading.get(heading, (None, None))
        result.append(
            {
                "order": index,
                "title": heading,
                "start_seconds": start,
                "end_seconds": end,
                "preview": (section.get("paragraphs") or [""])[0][:180],
            }
        )
    return result
