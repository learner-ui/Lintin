"""Independent structural diagnostics for Podwise knowledge comparisons.

The functions in this module are deliberately mechanical.  They expose
chapter-boundary, topic-coverage, and fact-density mismatches separately and
never convert those diagnostics into a semantic similarity score.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from .evaluate_reference_alignment import ordered_alignment, title_similarity


def _ratio(numerator: int, denominator: int) -> float | None:
    return round(numerator / denominator, 4) if denominator else None


def _valid_times(values: Sequence[Any]) -> tuple[list[float], list[int]]:
    parsed: list[float] = []
    missing: list[int] = []
    for index, value in enumerate(values):
        try:
            number = float(value)
        except (TypeError, ValueError):
            missing.append(index)
            continue
        if not math.isfinite(number) or number < 0:
            missing.append(index)
            continue
        parsed.append(number)
    return parsed, missing


def chapter_boundary_metrics(
    reference_starts: Sequence[Any],
    local_starts: Sequence[Any],
    *,
    tolerance_seconds: float = 15.0,
) -> dict[str, Any]:
    """Match ordered chapter starts without hiding insertions or deletions."""

    if not math.isfinite(tolerance_seconds) or tolerance_seconds < 0:
        raise ValueError("tolerance_seconds must be a finite nonnegative number")
    reference, missing_reference = _valid_times(reference_starts)
    local, missing_local = _valid_times(local_starts)
    if missing_reference or missing_local:
        return {
            "status": "unavailable",
            "reference_count": len(reference_starts),
            "local_count": len(local_starts),
            "matched_count": 0,
            "reference_recall": None,
            "local_precision": None,
            "tolerance_seconds": tolerance_seconds,
            "missing_reference_indices": missing_reference,
            "missing_local_indices": missing_local,
            "pairs": [],
            "unmatched_reference_indices": list(range(len(reference_starts))),
            "unmatched_local_indices": list(range(len(local_starts))),
            "lexical_only": False,
        }

    rows, columns = len(reference), len(local)
    table: list[list[tuple[int, float]]] = [[(0, 0.0)] * (columns + 1) for _ in range(rows + 1)]
    choices: list[list[str | None]] = [[None] * (columns + 1) for _ in range(rows + 1)]
    for row in range(1, rows + 1):
        for column in range(1, columns + 1):
            candidates: list[tuple[tuple[int, float], str, int]] = [
                (table[row - 1][column], "skip_reference", 0),
                (table[row][column - 1], "skip_local", 0),
            ]
            error = abs(reference[row - 1] - local[column - 1])
            if error <= tolerance_seconds:
                previous = table[row - 1][column - 1]
                candidates.append(((previous[0] + 1, previous[1] + error), "match", 1))
            best = min(candidates, key=lambda item: (-item[0][0], item[0][1], -item[2]))
            table[row][column], choices[row][column] = best[0], best[1]

    pairs: list[dict[str, Any]] = []
    row, column = rows, columns
    while row or column:
        choice = choices[row][column] if row and column else None
        if choice == "match":
            error = abs(reference[row - 1] - local[column - 1])
            pairs.append(
                {
                    "reference_index": row - 1,
                    "local_index": column - 1,
                    "reference_start_seconds": reference[row - 1],
                    "local_start_seconds": local[column - 1],
                    "absolute_error_seconds": round(error, 4),
                }
            )
            row -= 1
            column -= 1
        elif choice == "skip_reference":
            row -= 1
        elif choice == "skip_local":
            column -= 1
        elif row:
            row -= 1
        else:
            column -= 1
    pairs.reverse()
    matched_reference = {pair["reference_index"] for pair in pairs}
    matched_local = {pair["local_index"] for pair in pairs}
    return {
        "status": (
            "aligned"
            if len(pairs) == rows == columns
            else "boundary_count_or_position_mismatch"
        ),
        "reference_count": rows,
        "local_count": columns,
        "matched_count": len(pairs),
        "reference_recall": _ratio(len(matched_reference), rows),
        "local_precision": _ratio(len(matched_local), columns),
        "tolerance_seconds": tolerance_seconds,
        "mean_absolute_error_seconds": round(
            sum(pair["absolute_error_seconds"] for pair in pairs) / len(pairs), 4
        )
        if pairs
        else None,
        "pairs": pairs,
        "unmatched_reference_indices": [
            index for index in range(rows) if index not in matched_reference
        ],
        "unmatched_local_indices": [
            index for index in range(columns) if index not in matched_local
        ],
        "lexical_only": False,
    }


def chapter_records(
    items: Sequence[Mapping[str, Any]],
    starts: Sequence[Any],
) -> list[dict[str, Any]]:
    """Convert flattened chapter/topic/fact items into comparable records."""

    chapters: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for item in items:
        depth = item.get("depth")
        if depth == 1:
            current = {
                "title": str(item.get("text", "")),
                "topics": [],
            }
            chapters.append(current)
        elif depth == 2 and current is not None:
            current["topics"].append(
                {"title": str(item.get("text", "")), "fact_count": 0}
            )
        elif depth == 3 and current is not None and current["topics"]:
            current["topics"][-1]["fact_count"] += 1
    for index, chapter in enumerate(chapters):
        chapter["start_seconds"] = starts[index] if index < len(starts) else None
    return chapters


def _topic_items(chapter: Mapping[str, Any]) -> list[dict[str, Any]]:
    return [
        {
            "index": index,
            "text": str(topic.get("title", "")),
            "fact_count": int(topic.get("fact_count", 0)),
        }
        for index, topic in enumerate(chapter.get("topics", []))
        if isinstance(topic, Mapping)
    ]


def topic_coverage_metrics(
    reference_chapters: Sequence[Mapping[str, Any]],
    local_chapters: Sequence[Mapping[str, Any]],
    chapter_pairs: Sequence[Mapping[str, Any]],
    *,
    score: Callable[[str, str], float] = title_similarity,
    threshold: float = 0.2,
) -> dict[str, Any]:
    """Measure topic recall/precision within matched chapter boundaries."""

    if not 0 <= threshold <= 1:
        raise ValueError("threshold must be between 0 and 1")
    reference_count = sum(len(chapter.get("topics", [])) for chapter in reference_chapters)
    local_count = sum(len(chapter.get("topics", [])) for chapter in local_chapters)
    alignments: list[dict[str, Any]] = []
    matched_reference: set[tuple[int, int]] = set()
    matched_local: set[tuple[int, int]] = set()
    for chapter_pair in chapter_pairs:
        reference_index = int(chapter_pair["reference_index"])
        local_index = int(chapter_pair["local_index"])
        reference_topics = _topic_items(reference_chapters[reference_index])
        local_topics = _topic_items(local_chapters[local_index])
        alignment = ordered_alignment(
            reference_topics,
            local_topics,
            score=score,
            threshold=threshold,
        )
        for pair in alignment["pairs"]:
            matched_reference.add((reference_index, pair["reference_index"]))
            matched_local.add((local_index, pair["local_index"]))
        alignments.append(
            {
                "reference_chapter_index": reference_index,
                "local_chapter_index": local_index,
                "alignment": alignment,
            }
        )
    all_reference = {
        (chapter_index, topic_index)
        for chapter_index, chapter in enumerate(reference_chapters)
        for topic_index in range(len(chapter.get("topics", [])))
    }
    all_local = {
        (chapter_index, topic_index)
        for chapter_index, chapter in enumerate(local_chapters)
        for topic_index in range(len(chapter.get("topics", [])))
    }
    unmatched_reference = sorted(all_reference - matched_reference)
    unmatched_local = sorted(all_local - matched_local)
    return {
        "status": "aligned" if not unmatched_reference and not unmatched_local else "mismatch",
        "reference_topic_count": reference_count,
        "local_topic_count": local_count,
        "matched_topic_count": len(matched_reference),
        "reference_recall": _ratio(len(matched_reference), reference_count),
        "local_precision": _ratio(len(matched_local), local_count),
        "unmatched_reference_topics": [
            {"chapter_index": chapter, "topic_index": topic}
            for chapter, topic in unmatched_reference
        ],
        "unmatched_local_topics": [
            {"chapter_index": chapter, "topic_index": topic}
            for chapter, topic in unmatched_local
        ],
        "chapter_alignments": alignments,
        "threshold": threshold,
        "lexical_only": True,
    }


def fact_density_metrics(
    reference_chapters: Sequence[Mapping[str, Any]],
    local_chapters: Sequence[Mapping[str, Any]],
    topic_metrics: Mapping[str, Any],
) -> dict[str, Any]:
    """Compare terminal fact counts after topic alignment, independently."""

    rows: list[dict[str, Any]] = []
    reference_total = sum(
        int(topic.get("fact_count", 0))
        for chapter in reference_chapters
        for topic in chapter.get("topics", [])
        if isinstance(topic, Mapping)
    )
    local_total = sum(
        int(topic.get("fact_count", 0))
        for chapter in local_chapters
        for topic in chapter.get("topics", [])
        if isinstance(topic, Mapping)
    )
    for chapter_alignment in topic_metrics.get("chapter_alignments", []):
        reference_index = chapter_alignment["reference_chapter_index"]
        local_index = chapter_alignment["local_chapter_index"]
        reference_topics = _topic_items(reference_chapters[reference_index])
        local_topics = _topic_items(local_chapters[local_index])
        for pair in chapter_alignment["alignment"]["pairs"]:
            reference_facts = reference_topics[pair["reference_index"]]["fact_count"]
            local_facts = local_topics[pair["local_index"]]["fact_count"]
            rows.append(
                {
                    "reference_chapter_index": reference_index,
                    "local_chapter_index": local_index,
                    "reference_topic_index": pair["reference_index"],
                    "local_topic_index": pair["local_index"],
                    "reference_fact_count": reference_facts,
                    "local_fact_count": local_facts,
                    "absolute_count_delta": abs(local_facts - reference_facts),
                    "title_similarity": pair["similarity"],
                }
            )
    exact = sum(row["absolute_count_delta"] == 0 for row in rows)
    return {
        "status": (
            "aligned"
            if not topic_metrics.get("unmatched_reference_topics")
            and not topic_metrics.get("unmatched_local_topics")
            and local_total == reference_total
            and exact == len(rows)
            else "mismatch"
        ),
        "reference_fact_count": reference_total,
        "local_fact_count": local_total,
        "fact_count_delta": local_total - reference_total,
        "local_to_reference_ratio": _ratio(local_total, reference_total),
        "matched_topic_count": len(rows),
        "topics_with_exact_fact_count": exact,
        "mean_absolute_topic_delta": round(
            sum(row["absolute_count_delta"] for row in rows) / len(rows), 4
        )
        if rows
        else None,
        "topic_rows": rows,
        "counts_only": True,
    }


def compare_structure(
    reference_chapters: Sequence[Mapping[str, Any]],
    local_chapters: Sequence[Mapping[str, Any]],
    *,
    boundary_tolerance_seconds: float = 15.0,
    topic_threshold: float = 0.2,
) -> dict[str, Any]:
    """Return three independently inspectable structural diagnostics."""

    boundary = chapter_boundary_metrics(
        [chapter.get("start_seconds") for chapter in reference_chapters],
        [chapter.get("start_seconds") for chapter in local_chapters],
        tolerance_seconds=boundary_tolerance_seconds,
    )
    topics = topic_coverage_metrics(
        reference_chapters,
        local_chapters,
        boundary["pairs"],
        threshold=topic_threshold,
    )
    facts = fact_density_metrics(reference_chapters, local_chapters, topics)
    return {
        "schema_version": "podwise-independent-structure-metrics-v1",
        "diagnostic_only": True,
        "chapter_boundaries": boundary,
        "topic_coverage": topics,
        "fact_density": facts,
        "semantic_score": None,
        "target_95_proven": False,
    }
