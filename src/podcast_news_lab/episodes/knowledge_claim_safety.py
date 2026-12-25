"""Conservative checks for numeric and claim-strength drift after evidence resolution."""

import re
from collections.abc import Mapping
from typing import Any

_NUMBER = re.compile(r"(?:\d+(?:\.\d+)?|百分之[一二三四五六七八九十百千万点]+)")
_UNSUPPORTED_STRENGTH = (
    "翻倍",
    "倍增",
    "垄断巨头",
    "全面垄断",
    "绝对领先",
    "彻底领先",
)
_NUMERIC_EQUIVALENTS = {
    "百分之十": "10",
    "二百六十五": "265",
    "二零二二": "2022",
    "二零二六": "2026",
    "二零二五": "2025",
    "二零一四": "2014",
    "一九七一年": "1971",
    "一九九五年": "1995",
    "一百八十家": "180",
    "三百家": "300",
    "三十六": "36",
    "二十五": "25",
    "百分之三十六": "36%",
    "百分之二十五": "25%",
    "六十五万": "65万",
    "六成": "60%",
}


def _compact(value: str) -> str:
    return "".join(value.split())


def _normalized_numeric_text(value: str) -> str:
    """Make common Chinese numeral spellings comparable to model digits."""

    normalized = _compact(value)
    for source, target in _NUMERIC_EQUIVALENTS.items():
        normalized = normalized.replace(source, target)
    return normalized


def _source_text(item: Mapping[str, Any]) -> str:
    evidence = item.get("source_evidence")
    if not isinstance(evidence, Mapping):
        return str(item.get("source_quote") or "")
    return "".join(
        str(unit.get("text") or "") for unit in evidence.get("units", [])
        if isinstance(unit, Mapping)
    )


def _check_item(item: Mapping[str, Any], field: str) -> None:
    text = " ".join(
        str(item.get(key) or "")
        for key in ("name", "text", "question", "answer", "keyword", "explanation", "reason")
    )
    source = _normalized_numeric_text(_source_text(item))
    if not source:
        raise ValueError(f"{field} has no resolved source for claim safety")
    normalized_text = _normalized_numeric_text(text)
    missing_numbers = [token for token in _NUMBER.findall(normalized_text) if token not in source]
    if missing_numbers:
        excerpt = text[:320]
        support = source[:640]
        raise ValueError(
            f"{field} introduces unsupported numeric claims: {missing_numbers}; "
            f"output={excerpt!r}; supported_source={support!r}"
        )
    compact_text = _compact(text)
    for phrase in _UNSUPPORTED_STRENGTH:
        if phrase in compact_text and phrase not in source:
            excerpt = text[:320]
            support = source[:640]
            raise ValueError(
                f"{field} introduces unsupported claim strength: {phrase}; "
                f"output={excerpt!r}; supported_source={support!r}"
            )


def _check_surface_text(text: str, source: str, field: str) -> None:
    """Check summary/outline prose that has no per-item evidence object."""

    compact_text = _compact(text)
    compact_source = _compact(source)
    for phrase in _UNSUPPORTED_STRENGTH:
        if phrase in compact_text and phrase not in compact_source:
            excerpt = text[:320]
            support = compact_source[:640]
            raise ValueError(
                f"{field} introduces unsupported claim strength: {phrase}; "
                f"output={excerpt!r}; supported_source={support!r}"
            )


def validate_claim_safety(
    output: Mapping[str, Any], *, source_text: str | None = None
) -> dict[str, Any]:
    """Reject literal numeric/strength signals absent from selected support."""

    mindmap = output.get("mindmap")
    if isinstance(mindmap, Mapping):
        for chapter_index, chapter in enumerate(mindmap.get("children", [])):
            if not isinstance(chapter, Mapping):
                continue
            for topic_index, topic in enumerate(chapter.get("children", [])):
                if not isinstance(topic, Mapping):
                    continue
                for fact_index, fact in enumerate(topic.get("children", [])):
                    if isinstance(fact, Mapping):
                        _check_item(fact, f"fact {chapter_index}/{topic_index}/{fact_index}")
    for field in ("qa", "keywords", "highlights"):
        for index, item in enumerate(output.get(field, [])):
            if isinstance(item, Mapping):
                _check_item(item, f"{field} {index}")
    if source_text:
        _check_surface_text(str(output.get("summary") or ""), source_text, "summary")
        for index, item in enumerate(output.get("outline", [])):
            if isinstance(item, Mapping):
                surface = " ".join(
                    str(item.get(key) or "") for key in ("title", "preview", "focus")
                )
                _check_surface_text(surface, source_text, f"outline {index}")
    return dict(output)
