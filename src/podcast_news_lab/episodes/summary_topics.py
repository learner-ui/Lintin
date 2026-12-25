"""Lossless source addressing and topic grouping for summary generation."""

from __future__ import annotations

import re
from typing import Any


def source_catalog(transcript: str) -> list[dict[str, Any]]:
    """Build lossless punctuation addresses without treating them as semantic topics."""

    return [
        {
            "index": index,
            "start_char": match.start(),
            "end_char": match.end(),
            "text": match.group(),
        }
        for index, match in enumerate(
            re.finditer(r"[^。！？；，\n]*[。！？；，\n]|[^。！？；，\n]+$", transcript)
        )
    ]


def validate_partition(
    output: Any, catalog: list[dict[str, Any]]
) -> dict[str, Any]:
    """Require a lossless, ordered partition and stable topic identities."""

    if not isinstance(output, dict) or set(output) != {"blocks"}:
        raise ValueError("Partition requires blocks only")
    blocks = output["blocks"]
    if not isinstance(blocks, list) or not blocks:
        raise ValueError("Partition is empty")
    cursor = 0
    identities: dict[str, tuple[str, Any]] = {}
    for block in blocks:
        if not isinstance(block, dict) or set(block) != {
            "topic_id",
            "title",
            "question",
            "kind",
            "start",
            "end",
            "parent_topic_id",
            "relation",
        }:
            raise ValueError("Partition block shape is invalid")
        start, end = block["start"], block["end"]
        if type(start) is not int or type(end) is not int or start != cursor:
            raise ValueError("Partition has a gap, overlap or invalid index")
        if not start <= end < len(catalog):
            raise ValueError("Partition source range is invalid")
        for key in ("topic_id", "title", "question"):
            if not isinstance(block[key], str) or not block[key].strip():
                raise ValueError(f"Partition requires {key}")
        if block["kind"] not in {"content", "noncontent"} or block["relation"] not in {
            "new",
            "continuation",
            "example",
            "cause",
            "counterpoint",
            "consequence",
            "noncontent",
        }:
            raise ValueError("Partition kind or relation is invalid")
        identity = (block["kind"], block["parent_topic_id"])
        if block["topic_id"] in identities and identities[block["topic_id"]] != identity:
            raise ValueError("Revisited topic identity changed")
        identities[block["topic_id"]] = identity
        cursor = end + 1
    if cursor != len(catalog):
        raise ValueError("Partition does not cover the complete source")
    for topic_id, (_, parent) in identities.items():
        seen = {topic_id}
        while parent is not None:
            if not isinstance(parent, str) or parent not in identities or parent in seen:
                raise ValueError("Partition parent is missing or cyclic")
            seen.add(parent)
            parent = identities[parent][1]
    return output


def group_sources(
    partition: dict[str, Any], catalog: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Resolve model-selected ranges to unchanged local source text."""

    validate_partition(partition, catalog)
    groups: dict[str, dict[str, Any]] = {}
    for block in partition["blocks"]:
        if block["kind"] != "content":
            continue
        topic = groups.setdefault(
            block["topic_id"],
            {
                "topic_id": block["topic_id"],
                "title": block["title"],
                "question": block["question"],
                "parent_topic_id": block["parent_topic_id"],
                "source_ranges": [],
            },
        )
        start, end = block["start"], block["end"]
        topic["source_ranges"].append(
            {
                "start": start,
                "end": end,
                "relation": block["relation"],
                "start_char": catalog[start]["start_char"],
                "end_char": catalog[end]["end_char"],
                "text": "".join(row["text"] for row in catalog[start : end + 1]),
            }
        )
    if not groups:
        raise ValueError("Partition contains no content")
    return list(groups.values())
