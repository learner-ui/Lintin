from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))

from transcript_readability import (  # noqa: E402
    BODY_MARKER,
    content_key,
    gate,
    load_raw_segments,
    metrics,
    parse_transcript,
    render_body,
    slice_segments,
)


def test_metrics_and_gate_accept_approved_shape() -> None:
    markdown = "## 逐字稿\n\n### 主题\n\n这是一个完整段落。"

    measured = metrics(markdown)

    assert measured["heading_count"] == 1
    assert measured["paragraph_count"] == 1
    assert gate(measured) == ("PASS", [])


def test_gate_reports_readability_regressions() -> None:
    measured = {
        "heading_count": 0,
        "max_paragraph_chars": 191,
        "max_sentence_chars": 121,
        "ascii_question_marks": 1,
        "invalid_terminal_sequences": 1,
        "cjk_whitespace_cjk": 1,
        "body_paragraphs_without_terminal": 1,
    }

    result, failures = gate(measured)

    assert result == "FAIL"
    assert "heading_count=0" in failures
    assert "max_paragraph_chars=191 > 190" in failures
    assert "max_sentence_chars=121 > 120" in failures


def test_metrics_requires_transcript_body_marker() -> None:
    with pytest.raises(ValueError, match="逐字稿"):
        metrics("no transcript body")


def test_load_raw_segments_reads_only_segment_list(tmp_path: Path) -> None:
    raw = tmp_path / "4.raw.json"
    raw.write_text(
        json.dumps({"segments": [{"start_seconds": 1, "text": "hello"}]}),
        encoding="utf-8",
    )

    assert load_raw_segments(raw) == [{"start_seconds": 1, "text": "hello"}]


def test_alignment_render_pipeline_preserves_content_and_passes_gate() -> None:
    corrected = (
        "# Fixture\n\n"
        "> 版本：fixture\n\n"
        f"{BODY_MARKER}\n\n"
        "### 第一条新闻\n\n"
        "今天发布新产品。\n\n"
        "来源显示销量增长。\n"
    )
    raw_segments = [
        {"start_seconds": 0.0, "end_seconds": 1.0, "text": "第一条新闻"},
        {"start_seconds": 1.2, "end_seconds": 2.2, "text": "今天发布新产品"},
        {"start_seconds": 3.5, "end_seconds": 4.5, "text": "来源显示销量增长"},
    ]

    parsed = parse_transcript(corrected)
    segments, similarity = slice_segments(parsed, raw_segments)
    rendered_body, headings = render_body(segments, parsed.explicit_headings)
    measured = metrics(f"{BODY_MARKER}\n\n{rendered_body}")

    assert similarity == pytest.approx(1.0)
    assert headings == ["第一条新闻"]
    assert content_key(rendered_body) == content_key(parsed.body)
    assert gate(measured) == ("PASS", [])


def test_alignment_rejects_unrelated_raw_segments() -> None:
    parsed = parse_transcript(f"{BODY_MARKER}\n\n### 主题\n\n完全不同的中文内容。")

    with pytest.raises(ValueError, match="alignment ratio too low"):
        slice_segments(
            parsed,
            [{"start_seconds": 0.0, "end_seconds": 1.0, "text": "unrelated audio"}],
        )
