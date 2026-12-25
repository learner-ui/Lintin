"""Auditable, candidate-only chapter-boundary decisions.

This module deliberately stops before topic coverage and fact expansion.  It
validates the boundary decisions a planner makes and resolves source evidence
server-side, so later stages cannot silently use a different chapter split.
"""

from __future__ import annotations

from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import (
    indexed_source_catalog,
    resolve_indexed_source_index,
    source_boundary_evidence,
    source_fragment_index,
)
from podcast_news_lab.episodes.knowledge_plan_quality import (
    EDITORIAL_BOUNDARY_BASES,
    EDITORIAL_CHAPTER_ROLES_V16,
    title_quality_flags,
)

_DECISION_FIELDS = frozenset(
    {
        "source_index",
        "decision",
        "chapter_title",
        "chapter_role",
        "boundary_basis",
        "boundary_reason",
        "merge_into_source_index",
    }
)
_DECISIONS = frozenset({"keep", "merge"})


def validate_boundary_decision_plan(
    output: Mapping[str, Any], source_anchors: list[dict[str, Any]]
) -> dict[str, Any]:
    """Validate and resolve a model's ordered boundary candidate ledger.

    ``source_index`` is the only source coordinate the model may emit.  The
    returned plan is an internal canonical form: stable segment IDs, times and
    exact boundary evidence are resolved from the supplied transcript catalog.
    """

    if not isinstance(output, Mapping) or set(output) != {"boundary_decisions"}:
        raise ValueError("Boundary plan must contain only boundary_decisions")
    decisions = output.get("boundary_decisions")
    catalog = indexed_source_catalog(source_anchors)
    if not isinstance(decisions, list) or not 1 <= len(decisions) <= min(120, len(catalog)):
        raise ValueError("Boundary plan needs a bounded, nonempty decision list")

    fragments = source_fragment_index(source_anchors)
    normalized: list[dict[str, Any]] = []
    kept_indices: list[int] = []
    previous_index = -1
    for decision_index, raw in enumerate(decisions):
        if not isinstance(raw, Mapping) or set(raw) != _DECISION_FIELDS:
            raise ValueError(
                f"Boundary decision {decision_index} must use the exact decision schema"
            )
        source_index = raw.get("source_index")
        if type(source_index) is not int or source_index <= previous_index:
            raise ValueError("Boundary decisions must use strictly increasing source indices")
        resolve_indexed_source_index(
            source_index,
            source_anchors,
            catalog,
            field=f"boundary decision {decision_index}.source_index",
        )
        previous_index = source_index

    for decision_index, raw in enumerate(decisions):
        source_index = raw.get("source_index")
        source_segment_id = resolve_indexed_source_index(
            source_index,
            source_anchors,
            catalog,
            field=f"boundary decision {decision_index}.source_index",
        )
        fragment = fragments[source_segment_id]
        decision = raw.get("decision")
        reason = raw.get("boundary_reason")
        if decision not in _DECISIONS:
            raise ValueError(f"Boundary decision {decision_index} has an invalid decision")
        if not isinstance(reason, str) or not 8 <= len(reason.strip()) <= 240:
            raise ValueError(f"Boundary decision {decision_index} needs a concise boundary_reason")

        if decision == "keep":
            title = raw.get("chapter_title")
            role = raw.get("chapter_role")
            basis = raw.get("boundary_basis")
            if (
                not isinstance(title, str)
                or not title.strip()
                or title_quality_flags(title)["generic_only"]
                or title_quality_flags(title)["generic_prefix"]
            ):
                raise ValueError(
                    f"Boundary decision {decision_index} needs a concrete chapter_title"
                )
            if role not in EDITORIAL_CHAPTER_ROLES_V16:
                raise ValueError(f"Boundary decision {decision_index} has an invalid chapter_role")
            if basis not in EDITORIAL_BOUNDARY_BASES:
                raise ValueError(
                    f"Boundary decision {decision_index} has an invalid boundary_basis"
                )
            if not kept_indices and basis != "episode_start":
                raise ValueError("The first kept boundary must use episode_start")
            if kept_indices and basis == "episode_start":
                raise ValueError("Only the first kept boundary may use episode_start")
            if raw.get("merge_into_source_index") is not None:
                raise ValueError("Kept boundaries cannot have a merge target")
            kept_indices.append(source_index)
            canonical = {
                "source_index": source_index,
                "source_segment_id": source_segment_id,
                "start_seconds": fragment["start_seconds"],
                "boundary_evidence": source_boundary_evidence(fragment),
                "decision": "keep",
                "chapter_title": title.strip(),
                "chapter_role": role,
                "boundary_basis": basis,
                "boundary_reason": reason.strip(),
            }
        else:
            merge_target = raw.get("merge_into_source_index")
            if type(merge_target) is not int or merge_target not in kept_indices:
                raise ValueError(
                    "Merged boundaries must target an earlier kept source index"
                )
            if any(
                raw.get(key) is not None
                for key in ("chapter_title", "chapter_role", "boundary_basis")
            ):
                raise ValueError("Merged boundaries cannot have chapter metadata")
            canonical = {
                "source_index": source_index,
                "source_segment_id": source_segment_id,
                "start_seconds": fragment["start_seconds"],
                "boundary_evidence": source_boundary_evidence(fragment),
                "decision": "merge",
                "merge_into_source_index": merge_target,
                "merge_into_source_segment_id": resolve_indexed_source_index(
                    merge_target,
                    source_anchors,
                    catalog,
                    field=f"boundary decision {decision_index}.merge_into_source_index",
                ),
                "boundary_reason": reason.strip(),
            }
        normalized.append(canonical)

    if not kept_indices:
        raise ValueError("Boundary plan must keep at least one chapter")
    return {
        "boundary_decisions": normalized,
        "kept_boundaries": [
            deepcopy(decision)
            for decision in normalized
            if decision["decision"] == "keep"
        ],
        "diagnostic_only": True,
    }
