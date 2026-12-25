"""Export synthetic transcript-cleanup examples from the existing Python owners."""

from __future__ import annotations

import json
from pathlib import Path

from podcast_news_lab import transcript_cleanup_rules as rules

ROOT = Path(__file__).resolve().parents[1]


def fixtures() -> list[dict]:
    rows = []
    numbers = [
        "零",
        "〇",
        "幺",
        "一",
        "十",
        "十一",
        "二十",
        "一百零五",
        "一千二百三十四",
        "一万零一",
        "三万二",
        "二十点九九万",
        "六块五",
        "三块五毛",
        "百分之二十点五",
        "3.2万",
        "三四百",
        "一两千",
        "万一",
        "千万",
        "9007199254740993",
        "9007199254740992",
        "12345678901234567890123456789012345678901234567890",
        "0001.200",
        "二〇二六",
        "二点五亿",
        "1万零1",
        "三点〇五",
        "十一万",
        "十二亿三千万",
    ]
    sentences = numbers + [
        "售价二十点九九万元。",
        "星期三，三月三日。",
        "三家公司，两个人，第二个，一度。",
        "三万二和六块五。",
        "千万不要这么做。",
        "有千万人参与。",
        "百分之二十点五的增长。",
        "一百公里，三秒，两秒。",
        "三元钱，三块钱，三块五。",
        "价格三万，统计五千。",
        "九千九百九十九万元。",
        "Open AI 与 OpenAI。",
        "标点 ， 空格 。",
        "三月三日，星期三。",
    ]
    for text in numbers:
        n = rules._parse_zh_number(text)
        rows.append({"op": "parse", "args": [text], "expected": None if n is None else str(n)})
    for text in sentences:
        result, changes = rules.apply_deterministic_numeric_formatting(text)
        rows.append(
            {"op": "format", "args": [text], "expected": {"text": result, "changes": changes}}
        )
    pairs = [
        ("二十点九九万", "20.99 万"),
        ("六块五", "6 块 5"),
        ("六块五", "6.5元"),
        ("三万二", "32000"),
        ("百分之二十", "20%"),
        ("百分之二十", "20"),
        ("9007199254740993", "9007199254740992"),
        ("Open AI", "OpenAI"),
        ("三万", "3万"),
        ("值1.2", "值12"),
        ("增长-3%", "增长3%"),
        ("增长+3‰", "增长+3%"),
        ("你好，世界。", "你好世界"),
        ("Open AI，hello", "Open AI hello"),
        ("Open AI", "openai"),
        ("我用 Open AI", "我用Open AI"),
        ("一年半", "1年半"),
        ("Ａ Ｉ", "ａ ｉ"),
    ]
    for a, b in pairs:
        for op, fn in [
            ("numeric", rules._numeric_format_is_lossless),
            ("punctuation", rules._punctuation_change_is_lossless),
            ("merge", rules._token_merge_is_lossless),
        ]:
            rows.append({"op": op, "args": [a, b], "expected": fn(a, b)})
    for text, changes in [
        ("Open AI 和 Open AI", [{"source": "Open AI", "target": "OpenAI", "type": "token_merge"}]),
        ("三月三日", [{"source": "三", "target": "3", "type": "numeric_format"}]),
        ("保留原词", [{"source": "缺失", "target": "新词", "type": "entity"}]),
        ("你好，世界", [{"source": "你好世界", "target": "你好，世界。", "type": "punctuation"}]),
    ]:
        rows.append(
            {
                "op": "replay",
                "args": [text, changes],
                "expected": rules._apply_declared_changes(text, changes),
            }
        )
    from podcast_news_lab.transcript_cleanup_validation import (
        _is_suspicious_change,
        validate_cleanup_output,
    )

    for a, b in [
        ("模型", "模形"),
        ("人工智能", "人工职能"),
        ("行走", "航走"),
        ("重庆", "重亲"),
        ("银行", "银航"),
        ("学习", "学西"),
        ("会议", "回忆"),
        ("星星", "心心"),
        ("明星", "民星"),
        ("中国", "终国"),
        ("模", "摸"),
        ("模型ABC", "模形ABC"),
        ("人工智能模型啊", "人工职能模型啊"),
    ]:
        rows.append(
            {
                "op": "phonetic",
                "args": [a, b],
                "expected": rules._homophone_change_is_supported(a, b),
            }
        )
    for a, b in [
        ("abcd", "bcde"),
        ("tide", "diet"),
        ("abababab", "babababa"),
        ("原始逐字稿" * 60, "原始转录稿" * 60),
        ("短句", "短句" * 100),
        ("", "空"),
        ("a 😀 b", "a b 😀"),
    ]:
        rows.append({"op": "suspicious", "args": [a, b], "expected": _is_suspicious_change(a, b)})

    def check(source, target, changes=(), context=(), **extra):
        payload = {
            "segments": [
                {
                    "segment_id": "0",
                    "corrected_text": target,
                    "decision": "changed",
                    "changes": list(changes),
                }
            ],
            **extra,
        }
        sources = [{"segment_id": "0", "candidate_text": source}]
        try:
            expected = validate_cleanup_output(payload, sources, allowed_entity_context=context)
        except ValueError:
            expected = {"invalid": True}
        rows.append(
            {"op": "validate", "args": [payload, sources, list(context)], "expected": expected}
        )

    def patch(a, b, kind, score=1, evidence="deterministic_rule"):
        return {"source": a, "target": b, "type": kind, "confidence": score, "evidence": evidence}

    check("你好世界", "你好，世界。")
    check(
        "Clod and Open AI remain spoken.",
        "Claude and OpenAI remain spoken.",
        [patch("Open AI", "OpenAI", "token_merge")],
        entity_candidates=[
            {
                "segment_id": "0",
                "source_text": "Clod",
                "candidate_text": "Claude",
                "confidence": 0.8,
            },
            None,
            {"segment_id": 0, "source_text": "private-invalid"},
        ],
    )
    check("甲" * 170, "乙" * 170, [patch("甲" * 170, "乙" * 170, "entity", 0.1, "episode_context")])
    check("原话", "原话", entity_candidates=None)
    check("原话", "原话", entity_candidates=[None] * 49)
    check("不要删掉这句话", "删掉这句话")
    check("售价二十点九九万元", "售价20.99万元")
    check(
        "我们讨论Open AI 和 Open AI",
        "我们讨论OpenAI和OpenAI",
        [patch("Open AI", "OpenAI", "token_merge")],
    )
    check("我们讨论模型", "我们讨论模形", [patch("模型", "模形", "homophone", 0.96)])
    check("我们讨论模型", "我们讨论模形", [patch("模型", "模形", "homophone", 0.94)])
    check("我们讨论模型", "我们讨论模形", [patch("模型", "模形", "homophone", 0.96, "uncertain")])
    check(
        "谈到银航和经济",
        "谈到银行和经济",
        [patch("银航", "银行", "entity", 0.95)],
        ["本集主题：银行"],
    )
    check("谈到银航和经济", "谈到银行和经济", [patch("银航", "银行", "entity", 0.95)])
    check("我们用AI等产品", "我们用AI产品", [patch("AI等", "AI", "entity", 1)], ["AI"])
    check("价格1.2万", "价格12万", [patch("1.2", "12", "numeric_format")])
    check("价格1.2万", "价格1.二万", [patch("2", "二", "numeric_format")])
    check("保留原文", "保留，原文。", [{}, patch("原文", "内容", "punctuation"), None])
    check("原文", "# 标题")
    check("原文", "", [])
    check("原文", "原文", [patch("原文", "新词", "entity")] * 65)
    check("原文", "原文", [patch("原文", "新词", "entity", 2)])
    check(
        "原文",
        "原文",
        [],
        entity_candidates=[
            {"segment_id": "0", "source_text": "原文", "candidate_text": "原稿", "confidence": 0.9}
        ],
    )
    for content, terms in [
        ("今天谈人工职能的发展", ["人工智能"]),
        ("今天谈人工职能和人工智能", ["人工智能"]),
        ("银航", ["银行"]),
        ("人工职能，人工职能", ["人工智能"]),
        ("完全无关", ["人工智能"]),
    ]:
        value = {
            "segments": [
                {
                    "segment_id": "0",
                    "corrected_text": content,
                    "decision": "unchanged",
                    "changes": [],
                }
            ]
        }
        rows.append(
            {
                "op": "context",
                "args": [value, terms],
                "expected": rules.apply_contextual_entity_resolutions(value, context_terms=terms),
            }
        )
    sources = [
        {"segment_id": "0", "candidate_text": "原句"},
        {"segment_id": "1", "candidate_text": "下一句"},
    ]
    for ids in [("1", "0"), ("0", "0"), ("0", "2")]:
        payload = {
            "segments": [
                {
                    "segment_id": index,
                    "corrected_text": "原句" if index == "0" else "下一句",
                    "decision": "unchanged",
                }
                for index in ids
            ]
        }
        try:
            expected = validate_cleanup_output(payload, sources)
        except ValueError:
            expected = {"invalid": True}
        rows.append({"op": "validate", "args": [payload, sources, []], "expected": expected})
    from podcast_news_lab.episodes.cleanup import build_transcript_cleanup_batches

    segments = [
        {
            "id": str(i),
            "start_seconds": i * 0.5,
            "end_seconds": i + 1.0,
            "speaker": None,
            "text": text,
        }
        for i, text in enumerate(
            ["你好，\t世界😀", "原文不能截断" * 100, "Hello / world", "最后一段"]
        )
    ]
    for size in [256, 1000, 48000]:
        rows.append(
            {
                "op": "batches",
                "args": [segments, size],
                "expected": build_transcript_cleanup_batches(segments, max_chars=size),
            }
        )
    return rows


if __name__ == "__main__":
    output = (
        ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/TranscriptCleanupParity.json"
    )
    output.write_text(json.dumps(fixtures(), ensure_ascii=False, indent=2) + "\n")
    print(f"Exported {len(fixtures())} production-oracle cases")
