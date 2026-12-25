from __future__ import annotations

import math

import podcast_news_lab.transcript_text as transcript_text
from podcast_news_lab.transcript_text import split_transcript_sentences


def test_source_paragraph_identity_survives_timing_projection() -> None:
    sections = [
        {"title": "开场", "paragraphs": ["第一句。第二句。", "下一段。"]},
        {"title": "后续", "paragraphs": ["最后一句。"]},
    ]
    segments = [
        {"text": text, "speaker": "A", "start_seconds": i * 5, "end_seconds": i * 5 + 4}
        for i, text in enumerate(["第一句。", "第二句。", "下一段。", "最后一句。"])
    ]
    result = transcript_text.build_timed_transcript_sentences(sections, segments)
    assert [item["paragraph_id"] for item in result] == ["0:0", "0:0", "0:1", "1:0"]
    assert [item["text"] for item in result] == [item["text"] for item in segments]
    assert all(item["speaker"] == "A" for item in result)


def test_spoken_turn_split_retains_source_paragraph_identity() -> None:
    units = [
        {
            "text": "你好世界",
            "kind": "sentence",
            "paragraph_id": "0:2",
            "corrected_start": 0,
            "corrected_end": 4,
        }
    ]
    raw = [
        {"start": 0, "segment": {"speaker": "A", "start_seconds": 0, "end_seconds": 1}},
        {"start": 2, "segment": {"speaker": "B", "start_seconds": 1, "end_seconds": 2}},
    ]
    result = transcript_text._split_at_spoken_turns(units, raw, lambda offset: float(offset))
    assert [item["text"] for item in result] == ["你好", "世界"]
    assert [item["paragraph_id"] for item in result] == ["0:2", "0:2"]


def test_short_alignment_keeps_the_exact_character_matcher(monkeypatch) -> None:
    original = transcript_text.SequenceMatcher
    calls: list[tuple[int, int, bool]] = []

    class SpySequenceMatcher:
        def __init__(self, _isjunk, left, right, *, autojunk):
            calls.append((len(left), len(right), autojunk))
            self.matcher = original(_isjunk, left, right, autojunk=autojunk)

        def get_opcodes(self):
            return self.matcher.get_opcodes()

    monkeypatch.setattr(transcript_text, "SequenceMatcher", SpySequenceMatcher)
    corrected = "短文本需要精确对齐。"
    mapper = transcript_text._build_corrected_to_raw_mapper(corrected, corrected)

    assert mapper(len(corrected)) == len(corrected)
    assert calls == [(len(corrected), len(corrected), False)]


def test_long_alignment_avoids_a_full_character_matcher(monkeypatch) -> None:
    original = transcript_text.SequenceMatcher
    calls: list[tuple[int, int, bool]] = []

    class SpySequenceMatcher:
        def __init__(self, _isjunk, left, right, *, autojunk):
            calls.append((len(left), len(right), autojunk))
            self.matcher = original(_isjunk, left, right, autojunk=autojunk)

        def get_opcodes(self):
            return self.matcher.get_opcodes()

    monkeypatch.setattr(transcript_text, "SequenceMatcher", SpySequenceMatcher)
    corrected = "播客内容" * 7_000
    raw = "播客内容" * 6_999 + "播客新增内容"
    mapper = transcript_text._build_corrected_to_raw_mapper(corrected, raw)

    assert mapper(0) == 0
    assert mapper(len(corrected)) == len(raw)
    assert calls
    assert any(autojunk for _, _, autojunk in calls)
    assert not any(left == len(corrected) and right == len(raw) for left, right, _ in calls)


def test_anchor_mapper_preserves_a_zero_width_insertion() -> None:
    mapper = transcript_text._mapper_from_anchors(
        [(0, 0), (10, 10), (10, 14), (20, 24)],
        corrected_length=20,
        raw_length=24,
    )

    assert mapper(9) == 9
    assert mapper(10) == 14
    assert mapper(11) == 15
    assert mapper(20) == 24


def test_long_alignment_preserves_sentence_content_and_timing_bounds() -> None:
    corrected_sentences = [
        f"这是第{i}个测试句，包含一段足够长的播客内容用于验证时间映射边界，"
        "补充内容补充内容补充内容补充内容补充内容。"
        for i in range(260)
    ]
    raw_segments = [
        {
            "start_seconds": i * 2.0,
            "end_seconds": i * 2.0 + 1.5,
            "text": sentence.replace("，", "").replace("。", ""),
        }
        for i, sentence in enumerate(corrected_sentences)
    ]
    sections = [{"title": "开场", "paragraphs": ["".join(corrected_sentences)]}]

    result = transcript_text.build_timed_transcript_sentences(sections, raw_segments)

    assert [item["text"] for item in result] == corrected_sentences
    assert [item["id"] for item in result] == list(range(1, len(result) + 1))
    assert all(
        math.isfinite(item["start_seconds"])
        and math.isfinite(item["end_seconds"])
        and 0 <= item["start_seconds"] <= item["end_seconds"] <= raw_segments[-1]["end_seconds"]
        for item in result
    )
    assert all(
        current["start_seconds"] >= previous["start_seconds"]
        and current["end_seconds"] >= previous["end_seconds"]
        for previous, current in zip(result, result[1:], strict=False)
    )


def test_long_alignment_starts_at_the_next_raw_segment_boundary() -> None:
    first = "第一句" + "".join(f"甲{index:05d}" for index in range(2_200))
    second = "第二句" + "".join(f"乙{index:05d}" for index in range(2_200))
    third = "第三句"
    sections = [{"title": "开场", "paragraphs": [f"{first}。{second}。{third}。"]}]
    segments = [
        {"start_seconds": 0.0, "end_seconds": 10.0, "text": first},
        {"start_seconds": 20.0, "end_seconds": 30.0, "text": second},
        {"start_seconds": 40.0, "end_seconds": 50.0, "text": third},
    ]

    assert len(transcript_text._alignment_text(first + second + third)) > (
        transcript_text._LONG_ALIGNMENT_THRESHOLD
    )
    result = transcript_text.build_timed_transcript_sentences(sections, segments)

    assert [item["text"] for item in result] == [f"{first}。", f"{second}。", f"{third}。"]
    assert [item["start_seconds"] for item in result] == [0.0, 20.0, 40.0]


def test_split_transcript_sentences_handles_english_periods_without_decimal_splits() -> None:
    assert split_transcript_sentences(
        "Vision Pro users are limited. The ratio reached 1.39 billion."
    ) == [
        "Vision Pro users are limited.",
        "The ratio reached 1.39 billion.",
    ]


def test_split_transcript_sentences_keeps_common_name_abbreviations() -> None:
    assert split_transcript_sentences("Dr. Berman spoke. The team agreed.") == [
        "Dr. Berman spoke.",
        "The team agreed.",
    ]


def test_playback_clauses_keep_complete_text_and_short_leadins() -> None:
    text = "根据报道，企业今天公布了新的价格计划，消费者可以选择不同购买渠道，优惠暂时有效。"
    parts = transcript_text.split_transcript_playback_clauses(text)
    assert "".join(parts) == text
    assert parts[0] == "根据报道，企业今天公布了新的价格计划，"
    assert len(parts) == 2
    assert transcript_text.split_transcript_playback_clauses(
        "Dr. Chen tested v2.0. It cost 1.39 dollars."
    ) == ["Dr. Chen tested v2.0.", "It cost 1.39 dollars."]


def test_corrected_playback_uses_word_times_instead_of_character_interpolation() -> None:
    text = "今天讨论企业公布的新价格计划，接下来分析消费者怎样选择购买渠道。"
    words = [
        {
            "text": "今天讨论企业公布的新价格计划，",
            "start_seconds": 1.2,
            "end_seconds": 3.7,
            "speaker": "A",
        },
        {
            "text": "接下来分析消费者怎样选择购买渠道。",
            "start_seconds": 6.4,
            "end_seconds": 9.1,
            "speaker": "A",
        },
    ]
    result = transcript_text.build_timed_transcript_sentences(
        [{"title": "开场", "paragraphs": [text]}],
        [{"text": text, "start_seconds": 0, "end_seconds": 10}],
        word_timestamps=words,
    )
    assert result[0]["start_seconds"] == 1.2
    assert result[-1]["end_seconds"] == 9.1
    assert all(x["start_seconds"] in {1.2, 6.4} for x in result)
    assert all(x["end_seconds"] in {3.7, 9.1} for x in result)
    assert "".join(x["text"] for x in result) == text


def test_corrected_playback_preserves_speaker_changes_without_punctuation() -> None:
    words = [
        {"text": "怎么", "start_seconds": 1.0, "end_seconds": 1.5, "speaker": "A"},
        {"text": "选择", "start_seconds": 1.5, "end_seconds": 2.0, "speaker": "A"},
        {"text": "先看", "start_seconds": 2.1, "end_seconds": 2.5, "speaker": "B"},
        {"text": "价格", "start_seconds": 2.5, "end_seconds": 3.0, "speaker": "B"},
    ]
    result = transcript_text.build_timed_transcript_sentences(
        [{"title": "开场", "paragraphs": ["怎么选择先看价格。"]}],
        [{"text": "怎么选择先看价格", "start_seconds": 1.0, "end_seconds": 3.0}],
        word_timestamps=words,
    )
    assert [s["text"] for s in result] == ["怎么选择", "先看价格。"]
    assert [s["speaker"] for s in result] == ["A", "B"]
    assert [s["start_seconds"] for s in result] == [1.0, 2.1]


def test_corrected_playback_does_not_bridge_long_silence_or_lose_speaker() -> None:
    words = [
        {"text": "大家好", "start_seconds": 0.2, "end_seconds": 1.0, "speaker": "A"},
        {"text": "今天讨论", "start_seconds": 5.0, "end_seconds": 5.5, "speaker": "A"},
        {"text": "价格", "start_seconds": 5.7, "end_seconds": 6.0, "speaker": "A"},
    ]
    result = transcript_text.build_timed_transcript_sentences(
        [{"title": "开场", "paragraphs": ["大家好，今天讨论价格。"]}],
        [
            {
                "text": "大家好，今天讨论价格。",
                "start_seconds": 0.2,
                "end_seconds": 6.0,
                "speaker": "A",
            }
        ],
        word_timestamps=words,
    )
    assert [s["text"] for s in result] == ["大家好，", "今天讨论价格。"]
    assert all(s["speaker"] == "A" for s in result)
    assert result[0]["end_seconds"] == 1.0
    assert result[1]["start_seconds"] == 5.0
