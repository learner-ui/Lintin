from __future__ import annotations

import pytest
from pydantic import ValidationError

from podcast_news_lab.asr.cleanup import clean_text
from podcast_news_lab.asr.faithful import render_faithful_markdown
from podcast_news_lab.asr.local_backend import MLXWhisperBackend
from podcast_news_lab.asr.openai_backend import merge_boundary_text
from podcast_news_lab.asr.prompting import build_initial_prompt
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment


def test_chunk_boundary_overlap_is_removed() -> None:
    assert merge_boundary_text(["今天的新闻是苹果发布新品", "苹果发布新品后股价上涨"]) == (
        "今天的新闻是苹果发布新品后股价上涨"
    )


def test_repeated_hallucination_phrase_is_collapsed() -> None:
    assert clean_text("谢谢收看谢谢收看谢谢收看谢谢收看") == "谢谢收看"


def test_timestamp_monotonicity_is_validated() -> None:
    with pytest.raises(ValidationError):
        TranscriptResult(
            text="abc",
            segments=[
                TranscriptSegment(start_seconds=5, end_seconds=6, text="a"),
                TranscriptSegment(start_seconds=1, end_seconds=2, text="b"),
            ],
            backend="test",
            model="test",
            timestamp_origin="model_segment",
        )


def test_mlx_backend_clamps_overlapping_segment_boundaries(tmp_path) -> None:
    class FakeMLXWhisper:
        @staticmethod
        def transcribe(*_args, **_kwargs):
            return {
                "text": "第一句第二句",
                "language": "zh",
                "segments": [
                    {"start": 0.0, "end": 4.0, "text": "第一句"},
                    {"start": 3.5, "end": 7.0, "text": "第二句"},
                ],
            }

    backend = object.__new__(MLXWhisperBackend)
    backend.model = "test-model"
    backend._mlx_whisper = FakeMLXWhisper()

    result = backend.transcribe(tmp_path / "unused.mp3", "zh")

    assert [segment.text for segment in result.segments] == ["第一句", "第二句"]
    assert result.segments[1].start_seconds == 4.0
    assert result.segments[1].end_seconds == 7.0


def test_faithful_render_keeps_spoken_words() -> None:
    rendered = render_faithful_markdown(
        "测试",
        [
            TranscriptSegment(
                start_seconds=0,
                end_seconds=2,
                text="美团京东等等大厂",
            ),
            TranscriptSegment(
                start_seconds=2,
                end_seconds=4,
                text="他们将会继续投入",
            ),
        ],
    )
    assert "美团京东等等大厂" in rendered
    assert "他们将会继续投入" in rendered
    assert "美团京东等大厂" not in rendered


def test_faithful_render_keeps_english_sentence_spacing_and_terminal_punctuation() -> None:
    rendered = render_faithful_markdown(
        "Interview",
        [
            TranscriptSegment(
                start_seconds=0,
                end_seconds=2,
                text="Mark, welcome to SIGGRAPH.",
                speaker="speaker_0",
            ),
            TranscriptSegment(
                start_seconds=2.2,
                end_seconds=3,
                text="Hi.",
                speaker="speaker_1",
            ),
        ],
    )

    assert "Mark, welcome to SIGGRAPH. Hi." in rendered
    assert ".。" not in rendered
    assert ".，" not in rendered


def test_metadata_prompt_contains_fidelity_rule_and_title() -> None:
    prompt = build_initial_prompt(
        {
            "title": "风火轮",
            "description": "<p>美泰与 Circana</p><a href='https://example.com'>链接</a>",
        }
    )
    assert "不删减口语" in prompt
    assert "风火轮" in prompt
    assert "美泰与 Circana" in prompt
    assert "https://" not in prompt
