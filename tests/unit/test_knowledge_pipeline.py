from __future__ import annotations

import pytest

from podcast_news_lab.knowledge_pipeline import (
    KNOWLEDGE_OUTPUT_FIELDS,
    aggregate_knowledge_map_outputs,
    build_knowledge_map_chunks,
    validate_knowledge_map_output,
)


def _map_output() -> dict[str, object]:
    return {
        "summary": "局部摘要",
        "takeaways": ["局部要点"],
        "outline": [],
        "mindmap": {"name": "局部", "children": []},
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }


def test_build_knowledge_map_chunks_is_bounded_and_lossless() -> None:
    sections = [
        {"title": "开场", "paragraphs": ["开场内容。" * 100]},
        {"title": "第一部分", "paragraphs": ["第一部分内容。" * 100]},
    ]

    chunks = build_knowledge_map_chunks(
        sections,
        [{"title": "第一部分", "start_seconds": 12.5}],
        max_chars=700,
    )

    assert len(chunks) > 1
    assert [chunk.index for chunk in chunks] == list(range(1, len(chunks) + 1))
    assert all(chunk.char_count <= 700 for chunk in chunks)
    joined = "".join(
        str(item["text"])
        for chunk in chunks
        for item in chunk.sections
    )
    assert "开场内容。" * 100 in joined
    assert "第一部分内容。" * 100 in joined
    assert any(item["start_seconds"] == 12.5 for chunk in chunks for item in chunk.sections)


def test_aggregate_knowledge_map_outputs_preserves_order_and_metadata() -> None:
    sections = [
        {"title": "一", "paragraphs": ["第一段"]},
        {"title": "二", "paragraphs": ["第二段"]},
    ]
    chunks = build_knowledge_map_chunks(sections, [], max_chars=500)
    outputs = [_map_output() for _ in chunks]

    aggregated = aggregate_knowledge_map_outputs(chunks, outputs)

    assert [item["chunk_index"] for item in aggregated] == [chunk.index for chunk in chunks]
    assert aggregated[0]["map_output"]["summary"] == "局部摘要"
    assert all("text" not in item for item in aggregated[0]["sections"])
    assert aggregated[0]["sections"][0]["section_title"] == "一"


def test_knowledge_map_validation_rejects_missing_or_malformed_fields() -> None:
    output = _map_output()
    output.pop("qa")
    with pytest.raises(ValueError, match="missing fields: qa"):
        validate_knowledge_map_output(output)

    malformed = _map_output()
    malformed["mindmap"] = []
    with pytest.raises(ValueError, match="mindmap must be an object"):
        validate_knowledge_map_output(malformed)

    assert tuple(validate_knowledge_map_output(_map_output())) == KNOWLEDGE_OUTPUT_FIELDS
