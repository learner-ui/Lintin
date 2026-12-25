"""Build a prompt-only ledger that separates topic coverage from fact density."""

from collections.abc import Mapping, Sequence
from typing import Any


def build_topic_coverage_ledger(
    plan: Mapping[str, Any],
    source_anchors: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Describe every planned topic and its source span without changing the plan.

    The ledger is an internal renderer aid. It cannot add topics or provide
    facts; it only makes omissions visible when facts are compressed.
    """

    rows_by_id = {
        str(row.get("segment_id", row.get("source_segment_id", row.get("id")))): row
        for row in source_anchors
        if row.get("segment_id", row.get("source_segment_id", row.get("id"))) is not None
    }
    rows_by_index = {
        int(row.get("source_index", index)): row
        for index, row in enumerate(source_anchors)
        if isinstance(row.get("source_index", index), int)
    }
    ledger: list[dict[str, Any]] = []
    for chapter_index, chapter in enumerate(plan.get("outline", [])):
        for topic_index, topic in enumerate(chapter.get("topics", [])):
            source_window = topic.get("source_window")
            if isinstance(source_window, list) and source_window:
                selected_ids = [
                    str(segment_id)
                    for unit in source_window
                    if isinstance(unit, Mapping)
                    for segment_id in unit.get("_source_segment_ids", [])
                ]
                if not selected_ids:
                    raise ValueError("Topic source window has no source segments")
                ledger.append(
                    {
                        "chapter_index": chapter_index,
                        "topic_index": topic_index,
                        "title": str(topic.get("title") or ""),
                        "focus": str(topic.get("focus") or ""),
                        "source_segment_ids": list(dict.fromkeys(selected_ids)),
                        "source_character_count": sum(
                            len(str(unit.get("text") or ""))
                            for unit in source_window
                            if isinstance(unit, Mapping)
                        ),
                        "chapter_role": str(chapter.get("chapter_role") or ""),
                    }
                )
                continue
            support = (
                topic.get("support_source_segment_range")
                or topic.get("support_source_range")
                or topic.get("source_segment_range")
                or {}
            )
            start_index = support.get("start_source_index")
            end_index = support.get("end_source_index")
            if isinstance(start_index, int) and isinstance(end_index, int):
                if start_index > end_index:
                    raise ValueError("Topic support range is reversed")
                selected_rows = [
                    rows_by_index[index]
                    for index in range(start_index, end_index + 1)
                    if index in rows_by_index
                ]
                selected_ids = [
                    str(row.get("segment_id", row.get("source_segment_id", row.get("id"))))
                    for row in selected_rows
                    if row.get(
                        "segment_id", row.get("source_segment_id", row.get("id"))
                    ) is not None
                ]
                if not selected_rows:
                    raise ValueError("Topic ordinal support range is empty")
                text_chars = sum(
                    len(str(row.get("text") or "")) for row in selected_rows
                )
                ledger.append(
                    {
                        "chapter_index": chapter_index,
                        "topic_index": topic_index,
                        "title": str(topic.get("title") or ""),
                        "focus": str(topic.get("focus") or ""),
                        "source_segment_ids": selected_ids,
                        "source_character_count": text_chars,
                        "chapter_role": str(chapter.get("chapter_role") or ""),
                    }
                )
                continue
            start_id = str(support.get("start_segment_id") or "")
            end_id = str(support.get("end_segment_id") or "")
            source_ids = list(rows_by_id)
            if start_id in source_ids and end_id in source_ids:
                start = source_ids.index(start_id)
                end = source_ids.index(end_id)
                if start > end:
                    raise ValueError("Topic support range is reversed")
                selected_ids = source_ids[start : end + 1]
            else:
                selected_ids = []
            text_chars = sum(
                len(str(rows_by_id[item].get("text") or "")) for item in selected_ids
            )
            ledger.append(
                {
                    "chapter_index": chapter_index,
                    "topic_index": topic_index,
                    "title": str(topic.get("title") or ""),
                    "focus": str(topic.get("focus") or ""),
                    "source_segment_ids": selected_ids,
                    "source_character_count": text_chars,
                    "chapter_role": str(chapter.get("chapter_role") or ""),
                }
            )
    if not ledger:
        raise ValueError("Topic coverage ledger requires planned topics")
    if any(not item["source_segment_ids"] for item in ledger):
        raise ValueError("Topic coverage ledger requires a source span for every topic")
    return ledger
