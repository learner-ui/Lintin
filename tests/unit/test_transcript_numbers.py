from __future__ import annotations

import pytest

from podcast_news_lab.transcript_cleanup_rules import (
    _apply_declared_changes,
    _numeric_format_is_lossless,
    _punctuation_change_is_lossless,
    apply_deterministic_numeric_formatting,
)
from podcast_news_lab.transcript_cleanup_validation import validate_cleanup_output


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("每公斤八块八。", "每公斤 8 块 8。"),
        ("加购只需要两块五。", "加购只需要 2 块 5。"),
        ("售价大约是一万一。", "售价大约是 1 万 1。"),
        ("价格三千五，另一款两万五。", "价格 3 千 5，另一款 2 万 5。"),
        ("起售价是二十点九九万元。", "起售价是 20.99 万元。"),
        ("收入零点六亿元，增长百分之二点四。", "收入 0.6 亿元，增长 2.4%。"),
        ("从二十点九九万元到二十一点零零万元。", "从 20.99 万元到 21.00 万元。"),
        ("价格一万零一元。", "价格 10001 元。"),
        ("价格是8块八、1万一和20.99万元。", "价格是 8 块 8、1 万 1 和 20.99 万元。"),
        (
            "两家公司，四款车型，第二个系列，五年之后。",
            "两家公司，四款车型，第二个系列，五年之后。",
        ),
        ("一度下滑，三到四年，连续两年，外三元猪。", "一度下滑，三到四年，连续两年，外三元猪。"),
        ("三四年，一两次，两三千元，七八百人。", "三四年，一两次，两三千元，七八百人。"),
        (
            "万一失败，千万不要改写，十分理解，五花八门。",
            "万一失败，千万不要改写，十分理解，五花八门。",
        ),
        ("二零二六年九月九号，星期三，第二十期。", "2026 年 9 月 9 号，星期三，第二十期。"),
        ("八块八毛钱，一块来讨论。", "8 块 8 毛钱，一块来讨论。"),
        ("2万5千元和百分之2.4。", "2 万 5 千元和 2.4%。"),
        ("一度在一月上涨。", "一度在 1 月上涨。"),
        ("星期三，三月三号。", "星期三，3 月 3 号。"),
        ("第六个项目在六月开始。", "第六个项目在 6 月开始。"),
    ],
)
def test_numeric_units_preserve_spoken_notation_and_readability(source: str, expected: str) -> None:
    actual, changes = apply_deterministic_numeric_formatting(source)
    assert actual == expected
    assert apply_deterministic_numeric_formatting(actual) == (actual, [])
    assert all(_numeric_format_is_lossless(item["source"], item["target"]) for item in changes)
    replay = _apply_declared_changes(source, changes)
    assert replay is not None
    assert "".join(replay.split()) == "".join(actual.split())
    assert apply_deterministic_numeric_formatting(replay)[0] == actual


@pytest.mark.parametrize(
    ("source", "target", "accepted"),
    [
        ("八块八", "8 块 8", True),
        ("一万一", "1 万 1", True),
        ("一万一", "10001", False),
        ("一万一", "11000", False),
        ("一万零一", "10001", True),
        ("二十点九九万元", "20.99 万元", True),
        ("二十点九九万元", "20.991 万元", False),
        ("百分之二点四", "2.4%", True),
        ("百分之二点四", "2.4", False),
        ("八块八", "8.8 美元", False),
        ("一两年", "12 年", False),
        ("三四百人", "3400 人", False),
        ("大约两万元", "2 万元", False),
        ("二十点九九万元", "20.99 元", False),
        ("9007199254740992元", "9007199254740993元", False),
    ],
)
def test_numeric_patch_equivalence_keeps_scale_qualifiers_and_colloquial_forms(
    source: str, target: str, accepted: bool
) -> None:
    assert _numeric_format_is_lossless(source, target) is accepted


@pytest.mark.parametrize("patch_type", ["numeric_format", "token_merge"])
def test_validator_rejects_bad_numeric_value_then_formats_original(patch_type: str) -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "售价大约是10001。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "一万一",
                            "target": "10001",
                            "type": patch_type,
                            "confidence": 1.0,
                            "evidence": "deterministic_rule",
                        }
                    ],
                }
            ],
        },
        [{"segment_id": "1", "candidate_text": "售价大约是一万一。"}],
    )
    assert result["segments"][0]["corrected_text"] == "售价大约是 1 万 1。"
    assert len(result["rejected_changes"]) == 1


def test_numeric_fragment_cannot_inject_a_one_into_decimal_scale() -> None:
    source = "一两款产品，价格二十点九九万元。"
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "一两款产品，价格二十点九九1万元。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "万",
                            "target": "1万",
                            "type": "numeric_format",
                            "confidence": 1.0,
                            "evidence": "deterministic_rule",
                        }
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": source}],
    )
    assert result["segments"][0]["corrected_text"] == "一两款产品，价格 20.99 万元。"
    assert result["rejected_changes"][0]["reason"] == "numeric patch changes surrounding expression"


@pytest.mark.parametrize(
    ("source", "target"),
    [
        ("20.99万元", "2099万元"),
        ("2.4%", "2.4"),
        ("-3度", "3度"),
        ("气温-3度", "气温3度"),
        ("范围10-20", "范围10，20"),
    ],
)
def test_punctuation_cannot_change_numeric_meaning(source: str, target: str) -> None:
    assert not _punctuation_change_is_lossless(source, target)
