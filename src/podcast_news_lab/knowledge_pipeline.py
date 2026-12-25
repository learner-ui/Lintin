"""Pure helpers for bounded, resumable episode-knowledge generation.

The HTTP/provider boundary stays in :mod:`web_api`; this module only shapes
transcript chunks and validates/aggregates JSON exchanged with that boundary.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

KNOWLEDGE_MAP_CHUNK_MAX_CHARS = 48_000
KNOWLEDGE_OUTPUT_FIELDS = (
    "summary",
    "takeaways",
    "outline",
    "mindmap",
    "keywords",
    "highlights",
    "qa",
    "coverage",
)


@dataclass(frozen=True)
class KnowledgeMapChunk:
    """A deterministic bounded slice of the corrected transcript."""

    index: int
    sections: tuple[dict[str, Any], ...]
    text: str
    char_count: int

    def as_payload(self, *, count: int) -> dict[str, Any]:
        return {
            "chunk_index": self.index,
            "chunk_count": count,
            "char_count": self.char_count,
            "sections": [
                {key: value for key, value in item.items() if key != "text"}
                for item in self.sections
            ],
            "transcript": self.text,
        }


def _split_paragraph(text: str, limit: int) -> list[str]:
    """Split an unusually large paragraph without dropping source characters."""

    if len(text) <= limit:
        return [text]
    pieces: list[str] = []
    start = 0
    while start < len(text):
        end = min(len(text), start + limit)
        if end < len(text):
            boundary = max(
                text.rfind(mark, start + 1, end)
                for mark in ("。", "！", "？", "!", "?", ".", "\n", " ")
            )
            if boundary > start + limit // 2:
                end = boundary + 1
        pieces.append(text[start:end])
        start = end
    return pieces


def _chunk_char_count(items: Sequence[Mapping[str, Any]]) -> int:
    return len(json.dumps({"sections": list(items)}, ensure_ascii=False))


def build_knowledge_map_chunks(
    sections: Sequence[Mapping[str, Any]],
    outline: Sequence[Mapping[str, Any]],
    *,
    max_chars: int = KNOWLEDGE_MAP_CHUNK_MAX_CHARS,
) -> list[KnowledgeMapChunk]:
    """Pack transcript paragraphs into stable bounded chunks.

    Section boundaries and paragraph order are retained. A paragraph larger
    than the bound is split deterministically at punctuation where possible,
    then by character offset. The resulting text is the complete source text
    with only JSON/section metadata added by the caller.
    """

    if max_chars < 256:
        raise ValueError("Knowledge map chunk bound is too small")
    timestamps = {
        str(item.get("title") or ""): item.get("start_seconds")
        for item in outline
    }
    current: list[dict[str, Any]] = []
    chunks: list[KnowledgeMapChunk] = []

    def flush() -> None:
        if not current:
            return
        text = "\n\n".join(
            f"## {item['section_title']}\n{item['text']}" for item in current
        )
        chunks.append(
            KnowledgeMapChunk(
                index=len(chunks) + 1,
                sections=tuple(dict(item) for item in current),
                text=text,
                char_count=_chunk_char_count(current),
            )
        )
        current.clear()

    for section_order, section in enumerate(sections):
        title = str(section.get("title") or "逐字稿正文")
        paragraphs = [
            str(paragraph)
            for paragraph in section.get("paragraphs") or []
            if str(paragraph).strip()
        ]
        for paragraph_index, paragraph in enumerate(paragraphs):
            for piece_index, piece in enumerate(_split_paragraph(paragraph, max_chars // 2)):
                item = {
                    "section_title": title,
                    "section_order": section_order,
                    "paragraph_index": paragraph_index,
                    "piece_index": piece_index,
                    "start_seconds": timestamps.get(title),
                    "text": piece,
                }
                candidate = [*current, item]
                if current and _chunk_char_count(candidate) > max_chars:
                    flush()
                current.append(item)
    flush()
    return chunks


def validate_knowledge_map_output(output: Mapping[str, Any]) -> dict[str, Any]:
    """Reject incomplete map responses before they become checkpoints."""

    if not isinstance(output, Mapping):
        raise ValueError("Knowledge map output must be a JSON object")
    missing = [field for field in KNOWLEDGE_OUTPUT_FIELDS if field not in output]
    if missing:
        raise ValueError(f"Knowledge map output is missing fields: {', '.join(missing)}")
    if not isinstance(output.get("summary"), str):
        raise ValueError("Knowledge map summary must be text")
    for field in KNOWLEDGE_OUTPUT_FIELDS[1:]:
        value = output.get(field)
        if field == "mindmap":
            if not isinstance(value, Mapping):
                raise ValueError("Knowledge map mindmap must be an object")
        elif not isinstance(value, list):
            raise ValueError(f"Knowledge map {field} must be an array")
    return dict(output)


def aggregate_knowledge_map_outputs(
    chunks: Sequence[KnowledgeMapChunk],
    outputs: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Build reducer input while preserving chunk order and provenance."""

    if len(chunks) != len(outputs):
        raise ValueError("Knowledge map chunk/output counts do not match")
    return [
        {
            "chunk_index": chunk.index,
            "chunk_count": len(chunks),
            "sections": [
                {key: value for key, value in item.items() if key != "text"}
                for item in chunk.sections
            ],
            "map_output": validate_knowledge_map_output(output),
        }
        for chunk, output in zip(chunks, outputs, strict=True)
    ]


def validate_knowledge_reduce_output(output: Mapping[str, Any]) -> dict[str, Any]:
    """Require the reducer to preserve the public eight-field knowledge shape."""

    return validate_knowledge_map_output(output)
