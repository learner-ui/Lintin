from __future__ import annotations

import pytest

from podcast_news_lab import transcript_cleanup as legacy_cleanup
from podcast_news_lab.transcript_cleanup import apply_contextual_entity_resolutions
from podcast_news_lab.transcript_cleanup_contracts import (
    TranscriptCleanupOutput,
    TranscriptCleanupSegment,
)
from podcast_news_lab.transcript_cleanup_rules import (
    apply_deterministic_numeric_formatting,
    contextual_entity_resolutions,
    detect_transcript_language,
    normalize_cleanup_candidate,
)
from podcast_news_lab.transcript_cleanup_validation import validate_cleanup_output


def source_segments() -> list[dict[str, str]]:
    return [
        {
            "segment_id": "1",
            "raw_text": "今天 是 二 零 二 六 年。",
            "candidate_text": "今天是二零二六年。",
        },
        {
            "segment_id": "2",
            "raw_text": "思 富 兰 和 Open AI。",
            "candidate_text": "思富兰和Open AI。",
        },
    ]


def test_invalid_optional_edit_keeps_original_words_and_valid_neighbor_patch() -> None:
    source = [{"segment_id": "1", "candidate_text": "嗯，Open AI很好。"}]
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "OpenAI很好。",
                    "decision": " changed ",
                    "changes": [
                        {
                            "source": "嗯，",
                            "target": "",
                            "type": "punctuation",
                            "confidence": 1,
                            "evidence": "deterministic_rule",
                        },
                        {
                            "source": "Open AI",
                            "target": "OpenAI",
                            "type": " token_merge ",
                            "confidence": 1,
                            "evidence": " deterministic_rule",
                        },
                    ],
                }
            ]
        },
        source,
    )
    assert result["segments"][0]["corrected_text"] == "嗯，OpenAI很好。"
    assert len(result["segments"][0]["changes"]) == 1
    assert result["rejected_changes"][0]["target"] == ""
    assert "invalid change annotation" in result["rejected_segments"][0]["reason"]
    assert source[0]["candidate_text"] == "嗯，Open AI很好。"


def test_cleanup_reorders_only_complete_unique_segment_ids() -> None:
    source = [
        {"segment_id": "1", "candidate_text": "第一句。"},
        {"segment_id": "2", "candidate_text": "第二句。"},
    ]
    items = [
        {
            "segment_id": item["segment_id"],
            "corrected_text": item["candidate_text"],
            "decision": "unchanged",
        }
        for item in source
    ]
    result = validate_cleanup_output({"segments": list(reversed(items))}, source)
    assert [item["segment_id"] for item in result["segments"]] == ["1", "2"]
    assert result["reordered_segments"] is True
    for invalid in ([items[0]], [items[0], items[0]], [items[0], {**items[1], "segment_id": "3"}]):
        with pytest.raises(ValueError, match="same segment ids"):
            validate_cleanup_output({"segments": invalid}, source)


def test_invalid_optional_entity_candidates_do_not_drop_text_or_authorize_changes() -> None:
    source = [{"segment_id": "0", "candidate_text": "Clod and Open AI remain spoken."}]
    payload = {
        "segments": [
            {
                "segment_id": "0",
                "corrected_text": "Claude and OpenAI remain spoken.",
                "decision": "changed",
                "changes": [
                    {
                        "source": "Open AI",
                        "target": "OpenAI",
                        "type": "token_merge",
                        "confidence": 1,
                        "evidence": "deterministic_rule",
                    }
                ],
            }
        ],
        "entity_candidates": [
            {
                "segment_id": "0",
                "source_text": "Clod",
                "candidate_text": "Claude",
                "confidence": 0.8,
            },
            None,
            {"segment_id": 0, "source_text": "private-invalid"},
        ],
    }
    output = validate_cleanup_output(payload, source)
    assert output["segments"][0]["corrected_text"] == "Clod and OpenAI remain spoken."
    assert len(output["segments"][0]["changes"]) == 1
    assert len(output["entity_candidates"]) == 1
    assert output["rejected_entity_candidates"] == [
        {"candidate_index": 1, "reason": "invalid entity annotation"},
        {"candidate_index": 2, "reason": "invalid entity annotation"},
    ]
    assert source[0]["candidate_text"] == "Clod and Open AI remain spoken."
    for candidates in (None, {}, [None] * 49):
        with pytest.raises(ValueError):
            validate_cleanup_output({**payload, "entity_candidates": candidates}, source)
    with pytest.raises(ValueError):
        validate_cleanup_output({**payload, "segments": []}, source)


def test_rejected_oversized_entity_suggestion_retains_the_complete_original() -> None:
    source, target = "甲" * 170, "乙" * 170
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "0",
                    "corrected_text": target,
                    "decision": "changed",
                    "changes": [
                        {
                            "source": source,
                            "target": target,
                            "type": "entity",
                            "confidence": 0.1,
                            "evidence": "episode_context",
                        }
                    ],
                }
            ]
        },
        [{"segment_id": "0", "candidate_text": source}],
    )
    assert result["segments"][0]["corrected_text"] == source
    assert result["segments"][0]["changes"] == []
    assert result["entity_candidates"] == []
    assert (
        result["rejected_changes"][0]["reason"]
        == "entity target is not supported by local evidence"
    )
    assert result["rejected_entity_candidates"] == [
        {"segment_id": "0", "reason": "unsupported entity candidate outside bounds"}
    ]


def test_invalid_enum_does_not_authorize_a_rewrite() -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "利润增长。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "亏损",
                            "target": "利润",
                            "type": "rewrite",
                            "confidence": 1,
                            "evidence": "invented",
                        }
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": "亏损增长。"}],
    )
    assert result["segments"][0]["corrected_text"] == "亏损增长。"
    assert result["rejected_changes"]


def test_legacy_cleanup_exports_point_to_task_owned_modules() -> None:
    assert legacy_cleanup.TranscriptCleanupOutput is TranscriptCleanupOutput
    assert legacy_cleanup.TranscriptCleanupSegment is TranscriptCleanupSegment
    assert (
        legacy_cleanup.apply_deterministic_numeric_formatting
        is apply_deterministic_numeric_formatting
    )
    assert legacy_cleanup.contextual_entity_resolutions is contextual_entity_resolutions
    assert legacy_cleanup.detect_transcript_language is detect_transcript_language
    assert legacy_cleanup.normalize_cleanup_candidate is normalize_cleanup_candidate
    assert legacy_cleanup.validate_cleanup_output is validate_cleanup_output


def test_detect_transcript_language_uses_dominant_script() -> None:
    assert (
        detect_transcript_language(["This is an English interview about AI and products."]) == "en"
    )
    assert detect_transcript_language(["这是中文播客，讨论科技和商业变化。", "OpenAI"]) == "zh-Hans"
    assert detect_transcript_language(["12345 !!!"]) == "unknown"


def test_normalize_cleanup_candidate_only_removes_display_noise() -> None:
    assert normalize_cleanup_candidate("用 声 音 碰 撞 世界， 生 动。") == "用声音碰撞世界，生动。"
    assert normalize_cleanup_candidate("这是 一句。 下一句！") == "这是一句。下一句！"


def test_deterministic_numeric_formatting_keeps_spoken_value() -> None:
    corrected, changes = apply_deterministic_numeric_formatting(
        "今天是二零二六年的八月二十八号，一餐大概要花一百多块钱。"
    )

    assert corrected == "今天是 2026 年的 8 月 28 号，一餐大概要花 100 多块钱。"
    assert [item["target"] for item in changes] == ["2026", "8", "28", "100"]


def test_deterministic_numeric_formatting_does_not_change_ordinary_one() -> None:
    corrected, changes = apply_deterministic_numeric_formatting(
        "下面和我一同走进今天的节目，百草集和一个品牌也在关注。"
    )

    assert corrected == "下面和我一同走进今天的节目，百草集和一个品牌也在关注。"
    assert changes == []


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ("业务幺六八八", "业务 1688"),
        ("从两万五千五百元降到两万元", "从 25500 元降到 2 万元"),
        ("一百四十万人", "140 万人"),
        ("一亿两千万", "12000 万"),
        ("一亿零五百元", "100000500 元"),
        ("大家一块来分享，一种新的类别", "大家一块来分享，一种新的类别"),
        ("千万不要改写，万一出现错误", "千万不要改写，万一出现错误"),
        ("金额7亿美元和2万元", "金额 7 亿美元和 2 万元"),
    ],
)
def test_spoken_numeric_values_do_not_break_at_large_units(source: str, expected: str) -> None:
    assert apply_deterministic_numeric_formatting(source)[0] == expected


@pytest.mark.parametrize(
    ("source", "target", "accepted"),
    [
        ("无酒经营品", "无酒精饮品", True),
        ("付称", "复称", True),
        ("拖特包", "托特包", True),
        ("收入下滑", "业绩增长", False),
    ],
)
def test_local_homophone_repairs_require_matching_syllables(
    source: str, target: str, accepted: bool
) -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": target,
                    "decision": "changed",
                    "changes": [
                        {
                            "source": source,
                            "target": target,
                            "type": "homophone",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        }
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": source}],
    )
    assert result["segments"][0]["corrected_text"] == (target if accepted else source)
    assert bool(result["rejected_segments"]) is not accepted


def test_numeric_formatting_keeps_lexical_changes_in_the_audit() -> None:
    from podcast_news_lab.transcript_cleanup_rules import _apply_declared_changes

    original = "De ep Se ek 发售于九月十号。"
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "DeepSeek 发售于九月十号。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "De ep Se ek",
                            "target": "DeepSeek",
                            "type": "token_merge",
                            "confidence": 1.0,
                            "evidence": "deterministic_rule",
                        }
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": original}],
    )["segments"][0]
    assert result["changes"][0]["type"] == "token_merge"
    replay = _apply_declared_changes(original, result["changes"])
    assert apply_deterministic_numeric_formatting(replay)[0] == result["corrected_text"]


def test_contextual_entity_resolution_repairs_metadata_backed_cjk_aliases() -> None:
    assert contextual_entity_resolutions(
        "这里是生动活泼的节目，生动早咖啡今天讨论科技。",
        ["声动活泼", "声动早咖啡"],
    ) == [
        {
            "source": "生动早咖啡",
            "target": "声动早咖啡",
            "confidence": 0.8,
            "evidence": "episode_context",
        },
        {
            "source": "生动活泼",
            "target": "声动活泼",
            "confidence": 0.75,
            "evidence": "episode_context",
        },
    ]


def test_contextual_entity_resolution_adds_audit_without_touching_other_words() -> None:
    output = apply_contextual_entity_resolutions(
        {
            "segments": [
                {
                    "segment_id": "s1",
                    "corrected_text": "这里是生动活泼。",
                    "decision": "unchanged",
                    "changes": [],
                },
                {
                    "segment_id": "s2",
                    "corrected_text": "这是普通句子。",
                    "decision": "unchanged",
                    "changes": [],
                },
            ]
        },
        context_terms=["声动活泼"],
    )

    assert output["segments"][0]["corrected_text"] == "这里是声动活泼。"
    assert output["segments"][0]["changes"][0]["evidence"] == "episode_context"
    assert output["segments"][1]["corrected_text"] == "这是普通句子。"
    assert output["context_entity_resolutions"][0]["target_text"] == "声动活泼"


def test_validate_cleanup_output_accepts_faithful_corrections() -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "今天是 2026 年。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "二零二六年",
                            "target": "2026 年",
                            "type": "numeric_format",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        }
                    ],
                },
                {
                    "segment_id": "2",
                    "corrected_text": "丝芙兰和OpenAI。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "思富兰",
                            "target": "丝芙兰",
                            "type": "entity",
                            "confidence": 0.96,
                            "evidence": "episode_context",
                        },
                        {
                            "source": "Open AI",
                            "target": "OpenAI",
                            "type": "token_merge",
                            "confidence": 1.0,
                            "evidence": "glossary",
                        },
                    ],
                },
            ]
        },
        source_segments(),
        allowed_entity_context=["丝芙兰"],
    )

    assert [item["corrected_text"] for item in result["segments"]] == [
        "今天是 2026 年。",
        "丝芙兰和OpenAI。",
    ]
    assert result["rejected_segments"] == []


def test_validate_cleanup_output_rejects_missing_ids() -> None:
    with pytest.raises(ValueError, match="same segment ids"):
        validate_cleanup_output(
            {
                "segments": [
                    {
                        "segment_id": "1",
                        "corrected_text": "今天是 2026 年。",
                        "decision": "changed",
                        "changes": [],
                    }
                ]
            },
            source_segments(),
        )


def test_validate_cleanup_output_falls_back_when_changes_do_not_replay() -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "这是一段与原音频无关的全新摘要。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "今天是",
                            "target": "这是一段与原音频无关的全新摘要",
                            "type": "entity",
                            "confidence": 0.9,
                            "evidence": "episode_context",
                        }
                    ],
                },
                {
                    "segment_id": "2",
                    "corrected_text": "丝芙兰和OpenAI。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "思富兰",
                            "target": "丝芙兰",
                            "type": "entity",
                            "confidence": 0.96,
                            "evidence": "episode_context",
                        },
                        {
                            "source": "Open AI",
                            "target": "OpenAI",
                            "type": "token_merge",
                            "confidence": 1.0,
                            "evidence": "glossary",
                        },
                    ],
                },
            ]
        },
        source_segments(),
        allowed_entity_context=["丝芙兰"],
    )

    assert result["segments"][0]["corrected_text"] == "今天是 2026 年。"
    assert result["segments"][0]["decision"] == "changed"
    assert result["rejected_segments"][0]["reason"] in {
        "rewrote too much content",
        "declared changes do not reproduce corrected text",
        "entity target is not supported by local evidence",
    }


def test_validate_cleanup_output_rejects_unsupported_entity_but_keeps_batch() -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "抖音集团和 OpenAI。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "今天是二零二六年",
                            "target": "抖音集团和 OpenAI",
                            "type": "entity",
                            "confidence": 0.99,
                            "evidence": "episode_context",
                        }
                    ],
                },
                {
                    "segment_id": "2",
                    "corrected_text": "思富兰和OpenAI。",
                    "decision": "unchanged",
                    "changes": [],
                },
            ]
        },
        source_segments(),
        allowed_entity_context=["丝芙兰"],
    )

    assert result["segments"][0]["corrected_text"] == "今天是 2026 年。"
    assert result["segments"][1]["corrected_text"] == "思富兰和Open AI。"
    assert result["rejected_segments"][0]["segment_id"] == "1"


def test_validate_cleanup_output_keeps_punctuation_only_model_edit_without_change_list() -> None:
    sources = [
        {
            "segment_id": "1",
            "raw_text": (
                "视频团队也有所缩减 Vision Pro 的一大卖点就是沉浸式的视频"
                "不过这类内容制作起来并不便宜"
            ),
            "candidate_text": (
                "视频团队也有所缩减 Vision Pro 的一大卖点就是沉浸式的视频"
                "不过这类内容制作起来并不便宜"
            ),
        }
    ]

    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": (
                        "视频团队也有所缩减。Vision Pro 的一大卖点就是沉浸式的视频，"
                        "不过这类内容制作起来并不便宜。"
                    ),
                    "decision": "changed",
                    "changes": [],
                }
            ]
        },
        sources,
    )

    assert result["segments"][0]["corrected_text"].endswith("并不便宜。")
    assert result["segments"][0]["decision"] == "changed"
    assert result["segments"][0]["changes"][0]["type"] == "punctuation"
    assert result["rejected_segments"] == []


def test_cleanup_keeps_independent_repairs_when_one_entity_is_unverified() -> None:
    source = "An throp ic 的 Cloud 和 C ode x。"
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "Anthropic 的 Claude 和 Codex。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "An throp ic",
                            "target": "Anthropic",
                            "type": "token_merge",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        },
                        {
                            "source": "Cloud",
                            "target": "Claude",
                            "type": "entity",
                            "confidence": 0.99,
                            "evidence": "glossary",
                        },
                        {
                            "source": "C ode x",
                            "target": "Codex",
                            "type": "token_merge",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        },
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": source}],
    )
    assert result["segments"][0]["corrected_text"] == "Anthropic 的 Cloud 和 Codex。"
    assert len(result["segments"][0]["changes"]) == 2
    assert result["rejected_changes"][0]["source"] == "Cloud"
    assert result["entity_candidates"][0]["candidate_text"] == "Claude"


def test_cleanup_replays_punctuation_after_entity_despite_boundary_spaces() -> None:
    source = "我是梦一， Open AI 发布消息。"
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "我是 Mengyi。OpenAI 发布消息。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "梦一",
                            "target": "Mengyi",
                            "type": "entity",
                            "confidence": 0.99,
                            "evidence": "episode_context",
                        },
                        {
                            "source": "Open AI",
                            "target": "OpenAI",
                            "type": "token_merge",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        },
                        {
                            "source": "我是 Mengyi，OpenAI 发布消息。",
                            "target": "我是 Mengyi。OpenAI 发布消息。",
                            "type": "punctuation",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        },
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": source}],
        allowed_entity_context=["主播 Mengyi"],
    )
    assert result["segments"][0]["corrected_text"] == "我是 Mengyi。OpenAI 发布消息。"
    assert result["rejected_segments"] == []


def test_cleanup_does_not_adopt_undeclared_words_with_valid_token_merge() -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "OpenAI 已经解决全部问题。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "Open AI",
                            "target": "OpenAI",
                            "type": "token_merge",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        },
                        {
                            "source": "OpenAI 正在研究。",
                            "target": "OpenAI 已经解决全部问题。",
                            "type": "punctuation",
                            "confidence": 0.99,
                            "evidence": "deterministic_rule",
                        },
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": "Open AI 正在研究。"}],
    )
    assert result["segments"][0]["corrected_text"] == "OpenAI 正在研究。"
    assert result["rejected_changes"][0]["reason"] == "punctuation change alters text"


@pytest.mark.parametrize(("source", "target"), [("百分之十", "10"), ("十元", "10美元")])
def test_numeric_patch_cannot_change_units_or_percentage(source: str, target: str) -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": target,
                    "decision": "changed",
                    "changes": [
                        {
                            "source": source,
                            "target": target,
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
    assert (
        result["segments"][0]["corrected_text"] == apply_deterministic_numeric_formatting(source)[0]
    )
    assert result["rejected_changes"][0]["reason"] == "numeric value changed"


def test_entity_replacement_cannot_swallow_adjacent_qualifier() -> None:
    result = validate_cleanup_output(
        {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "L Catterton牵头。",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "El Carter 等",
                            "target": "L Catterton",
                            "type": "entity",
                            "confidence": 0.99,
                            "evidence": "episode_context",
                        }
                    ],
                }
            ]
        },
        [{"segment_id": "1", "candidate_text": "El Carter 等牵头。"}],
        allowed_entity_context=["L Catterton"],
    )
    assert result["segments"][0]["corrected_text"] == "El Carter 等牵头。"
    assert (
        result["rejected_changes"][0]["reason"] == "entity correction removes adjacent spoken words"
    )
