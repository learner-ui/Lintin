"""Strict translated-field coverage; source order and identities remain authoritative."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

from podcast_news_lab.episodes.translation_mindmap import untranslated


def translated_fields(
    output: Mapping[str, Any], source: Mapping[str, Any], language: str
) -> dict[str, Any]:
    def text(value: Any, original: Any, field: str) -> str:
        original = str(original or "").strip()
        if not original and value is None:
            return ""
        if not isinstance(value, str) or untranslated(original, value, language):
            raise ValueError(f"Translation is incomplete: {field}")
        return value.strip()

    knowledge = source["knowledge"]
    result: dict[str, Any] = {
        "summary": text(output.get("summary"), knowledge.get("summary"), "summary")
    }
    for name, fields in (
        ("takeaways", ()),
        ("outline", ("title", "preview")),
        ("keywords", ("keyword", "explanation")),
        ("highlights", ("text", "reason")),
        ("qa", ("question", "answer")),
    ):
        originals = knowledge.get(name) or []
        items = output.get(name, [] if not originals else None)
        if not isinstance(items, list) or len(items) != len(originals):
            raise ValueError(f"Translation is incomplete: {name} item count")
        values = []
        for index, (original, item) in enumerate(zip(originals, items, strict=True)):
            if fields:
                if not isinstance(item, dict) or not isinstance(original, dict):
                    raise ValueError(f"Translation is incomplete: {name}[{index}]")
                values.append(
                    {
                        field: text(
                            item.get(field), original.get(field), f"{name}[{index}].{field}"
                        )
                        for field in fields
                    }
                )
            else:
                values.append(text(item, original, f"{name}[{index}]"))
        result[name] = values

    originals = source["transcript"]
    items = output.get("transcript", [] if not originals else None)
    if not isinstance(items, list) or len(items) != len(originals):
        raise ValueError("Translation is incomplete: transcript sentence count")
    expected = {str(item["sentence_id"]): item for item in originals}
    by_id = {}
    for item in items:
        key = item.get("sentence_id") if isinstance(item, dict) else None
        # Some providers emit integral IDs as JSON numbers. This is lossless;
        # positional fallback, fractional IDs and bools are never acceptable.
        if type(key) not in (str, int):
            raise ValueError("Translation transcript has invalid sentence ids")
        key = str(key)
        # Archived provider replies contain numeric IDs such as "85,". Strip
        # this serialization typo only when it identifies an existing source ID;
        # uniqueness is still checked after normalization, never by list position.
        if key not in expected and re.fullmatch(r"[0-9]+,", key) and key[:-1] in expected:
            key = key[:-1]
        if key not in expected or key in by_id:
            raise ValueError("Translation transcript has duplicate or unknown sentence ids")
        by_id[key] = text(item.get("text"), expected[key]["text"], f"transcript[{key}]")
    result["transcript"] = [
        {"sentence_id": item["sentence_id"], "text": by_id[str(item["sentence_id"])]}
        for item in originals
    ]
    return result
