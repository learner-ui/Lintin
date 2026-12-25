"""Contracts shared by the opt-in two-stage episode summary path."""

from __future__ import annotations

import re
from collections.abc import Mapping
from types import MappingProxyType
from typing import Any

SUMMARY_MODES = frozenset(
    {"feature_lead", "daily_digest", "single_thesis", "narrative_history", "english_interview"}
)
SUMMARY_PLAN_VERSION = "episode-summary-plan-v6-budgeted-closing-coverage"
SUMMARY_RENDER_VERSION = "episode-summary-render-v6-budgeted-final-compression"
DEFAULT_SUMMARY_PROFILE = "legacy_v6"
TOPIC_ROUTE_SUMMARY_PROFILE = "topic_route_v1"
SUMMARY_PROFILES = frozenset({DEFAULT_SUMMARY_PROFILE, TOPIC_ROUTE_SUMMARY_PROFILE})
SUMMARY_TOPIC_SEGMENT_VERSION = "episode-summary-segment-v1-source-topics"
SUMMARY_TOPIC_COMPOSE_VERSIONS: Mapping[str, str] = MappingProxyType(
    {
        "daily_digest": "episode-summary-compose-v8-soft-ranking-coverage-recheck",
        "feature_lead": "episode-summary-compose-v12-feature-lead-compression",
        "single_thesis": "episode-summary-compose-v9-mode-aware-closing",
        "narrative_history": "episode-summary-compose-v9-mode-aware-closing",
        "english_interview": "episode-summary-compose-v10-english-constraint-retention",
    }
)


def validate_summary_plan(output: Any) -> dict[str, Any]:
    """Normalize the planner's small, ordered information-unit contract."""

    required = {"summary_mode", "thesis", "units", "omit"}
    if not isinstance(output, dict) or set(output) != required:
        raise ValueError("Summary plan must contain summary_mode, thesis, units and omit only")
    if output.get("summary_mode") not in SUMMARY_MODES:
        raise ValueError("Summary plan has an unknown summary_mode")
    thesis = output.get("thesis")
    if not isinstance(thesis, str) or not thesis.strip():
        raise ValueError("Summary plan thesis must be non-empty")
    units = output.get("units")
    if not isinstance(units, list) or not 3 <= len(units) <= 7:
        raise ValueError("Summary plan must contain 3 to 7 units")
    normalized: list[dict[str, Any]] = []
    for order, unit in enumerate(units, start=1):
        if not isinstance(unit, dict) or set(unit) != {"order", "role", "point", "priority"}:
            raise ValueError("Summary plan units have an invalid shape")
        if unit.get("order") != order:
            raise ValueError("Summary plan unit order must be contiguous")
        if unit.get("priority") not in {"must", "optional"}:
            raise ValueError("Summary plan unit priority is invalid")
        role, point = unit.get("role"), unit.get("point")
        if not isinstance(role, str) or not role.strip():
            raise ValueError("Summary plan unit role must be non-empty")
        if not isinstance(point, str) or not point.strip():
            raise ValueError("Summary plan unit point must be non-empty")
        normalized.append(
            {
                "order": order,
                "role": role.strip(),
                "point": point.strip(),
                "priority": unit["priority"],
            }
        )
    omit = output.get("omit")
    if not isinstance(omit, list) or any(not isinstance(item, str) for item in omit):
        raise ValueError("Summary plan omit must be a string list")
    return {
        "summary_mode": output["summary_mode"],
        "thesis": thesis.strip(),
        "units": normalized,
        "omit": [item.strip() for item in omit if item.strip()],
    }


def validate_summary_output(output: Any) -> dict[str, str]:
    """Validate the public summary payload without accepting extra fields."""

    if not isinstance(output, dict) or set(output) != {"summary"}:
        raise ValueError("Summary output must contain only the summary key")
    summary = output.get("summary")
    if not isinstance(summary, str) or not summary.strip():
        raise ValueError("Summary output must be a non-empty string")
    return {"summary": summary.strip()}


def validate_summary_render_output(
    output: Any, metadata: Mapping[str, Any]
) -> dict[str, str]:
    """Apply the v6 profile bounds used by the opt-in production candidate."""

    result = validate_summary_output(output)
    summary = result["summary"]
    mode = str(metadata.get("summary_mode") or "")
    language = str(metadata.get("language") or metadata.get("transcript_language") or "zh")
    if language == "en" or mode == "english_interview":
        words = len(re.findall(r"[A-Za-z]+(?:['-][A-Za-z]+)*", summary))
        if not 115 <= words <= 145:
            raise ValueError(
                f"summary has {words} English words; expected 115-145 for english_interview"
            )
        sentence_count = len(re.findall(r"[.!?](?:\s|$)", summary))
    else:
        bounds = {
            "feature_lead": (220, 285),
            "daily_digest": (285, 375),
            "single_thesis": (220, 345),
            "narrative_history": (240, 320),
        }
        minimum, maximum = bounds.get(mode, (220, 390))
        if not minimum <= len(summary) <= maximum:
            raise ValueError(
                f"summary has {len(summary)} Chinese characters; expected "
                f"{minimum}-{maximum} for {mode}"
            )
        sentence_count = summary.count("。")
    if not 4 <= sentence_count <= 6:
        raise ValueError(f"summary has {sentence_count} sentences; expected 4-6")
    if summary.count("；") + summary.count(";") > 1:
        raise ValueError("summary uses more than one semicolon")
    return result
