"""Separate complete, server-owned support from a selected display excerpt."""

from collections.abc import Mapping
from typing import Any


def attach_evidence_excerpt(
    item: dict[str, Any], rows: list[Mapping[str, Any]], *, field: str,
    display_unit_index: int = 0, allow_long_unit: bool = False,
) -> None:
    """Keep every validated unit; the excerpt is only a navigation/display anchor."""

    if "source_evidence" in item or "source_quote_kind" in item:
        raise ValueError(f"{field} cannot supply server-owned evidence records")
    # Keep the display anchor deterministic. Model-selected anchors add a
    # second failure mode without improving source fidelity.
    index = display_unit_index
    if type(index) is not int or not 0 <= index < len(rows):
        raise ValueError(f"{field} display index must identify selected support")
    quote = str(rows[index]["text"]).strip()
    span = None
    if allow_long_unit and len("".join(quote.split())) > 800:
        text = str(rows[index]["text"])
        start = len(text) - len(text.lstrip())
        count, end, sentence_end, word_end = 0, start, None, None
        for offset in range(start, len(text)):
            char = text[offset]
            count += not char.isspace()
            if count > 800:
                break
            end = offset + 1
            if count >= 12:
                if char in "。！？.!?\n":
                    sentence_end = end
                elif char.isspace():
                    word_end = offset
        end = sentence_end or word_end or end
        while end > start and text[end - 1].isspace():
            end -= 1
        quote = text[start:end]
        span = {"unit_index": index, "start_character": start, "end_character": end}
    if not 12 <= len("".join(quote.split())) <= 800:
        raise ValueError(f"{field} display excerpt must contain 12 to 800 nonspace characters")
    item["source_evidence"] = {
        "version": "complete-units-v1",
        "display_unit_index": index,
        "units": [
            {
                "text": row["text"],
                "start_seconds": row["start_seconds"],
                "source_segment_ids": list(row["_source_segment_ids"]),
                "owner_topic": list(row["_owner_topic"]),
            }
            for row in rows
        ],
    }
    item["source_quote"] = quote
    if span is not None:
        item["source_evidence"]["display_span"] = [span]
        item["source_evidence"]["display_span_coordinate"] = "unit-text-unicode-codepoints-v1"
    item["source_quote_kind"] = "display_excerpt"
    item.pop("display_source_index", None)
