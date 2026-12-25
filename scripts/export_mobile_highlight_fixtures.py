"""Freeze actual production highlight rules using synthetic text, without providers."""

from __future__ import annotations

import argparse
import hashlib
import json
from copy import deepcopy
from pathlib import Path

from podcast_news_lab.episodes import knowledge_highlights as production
from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/HighlightParity.json"
SOURCES = [
    "src/podcast_news_lab/episodes/knowledge_highlights.py",
    "src/podcast_news_lab/transcript_cleanup_rules.py",
]


def evaluate(operation, arguments):
    rows = [
        {
            "text": text,
            "source_index": arguments.get(
                "indices", list(range(len(arguments.get("sources", []))))
            )[index],
        }
        for index, text in enumerate(arguments.get("sources", []))
    ]
    if operation == "clean_selected":
        return production.clean_selected_highlight_display(arguments["text"])
    if operation == "candidates":
        return production.highlight_quote_candidates(
            rows, sentences_only=arguments["sentences_only"]
        )
    if operation == "normalize":
        return normalize_cleanup_candidate(arguments["text"])
    if operation == "lossless":
        return production._highlight_punctuation_is_lossless(
            arguments["source"], arguments["target"]
        )
    if operation == "select":
        return production.select_highlight_quote(arguments["quote"], rows)
    if operation == "between":
        return production.highlight_quote_between(arguments["start"], arguments["end"], rows)
    if operation == "punctuate":
        return production.punctuate_highlight_candidate(arguments["text"], arguments["edits"])
    if operation == "clean":
        text, audit = production.clean_highlight_display(arguments["text"], arguments["edits"])
        return {"text": text, "edits": audit}
    if operation == "display":
        text, audit = production.validate_highlight_display(
            arguments["source"], arguments["display"]
        )
        return {"text": text, "edits": audit}
    if operation == "render":
        return production.render_highlight_quote(arguments["item"], rows)
    raise AssertionError(operation)


def cases():
    result = []

    def add(operation, name, **arguments):
        before = deepcopy(arguments)
        try:
            output, error = evaluate(operation, arguments), None
        except ValueError as exc:
            output, error = None, str(exc)
        assert arguments == before
        result.append(
            dict(
                operation=operation,
                name=f"{operation}-{name}",
                arguments=arguments,
                output=output,
                error=error,
            )
        )

    whitespace = [
        *range(9, 14),
        *range(28, 33),
        0x85,
        0xA0,
        0x1680,
        *range(0x2000, 0x200B),
        0x2028,
        0x2029,
        0x202F,
        0x205F,
        0x3000,
        0x200B,
        0xFEFF,
    ]
    for codepoint in whitespace:
        char = chr(codepoint)
        add(
            "normalize",
            f"space-{codepoint}",
            text=f"{char}中{char}文{char}。{char}English{char}words{char}",
        )
    for index, text in enumerate(
        [
            "",
            " \t ",
            "（ 韩 国 ） 한 글 。",
            "a\u0301 b é",
            "中 文 、 日 本 語",
            "Open  AI costs 3.5%",
            "漢 𠀀 字",
            "「 中 文 」",
            "Ａ Ｂ １ ２",
        ]
    ):
        add("normalize", str(index), text=text)
    for index, (source, target) in enumerate(
        [
            ("Good ideas, still need feedback", "Good ideas still need feedback."),
            ("become, you", "becomeyou"),
            ("增长3.5%", "增长35%"),
            ("增长3.5%", "增长3.5"),
            ("变化-3.5%", "变化3.5%"),
            ("尚未批准", "已经批准"),
            ("Don’t change", "Don't change"),
            ("十二点五万元", "十二点五万元。"),
            ("一。分钱", "一分钱"),
            ("3.5", "3。5"),
            ("a\u0301", "a"),
            ("é", "e\u0301"),
            ("ＡＢ１２", "ＡＢ１２。"),
            ("x_1", "x1"),
            ("value +٣.٥%", "value ٣.٥%"),
            ("⁴", "4"),
            ("３.５%", "３５%"),
        ]
    ):
        add("lossless", str(index), source=source, target=target)
    quote = "产品对用户干扰更少，可以远离屏幕追踪健康状况。"
    raw = "😀背景 产品 对 用户 干扰 更少 可以 远离 屏幕 追踪 健康状况 下一条报道"
    add("select", "raw-codepoints", quote=quote, sources=[raw])
    add(
        "select",
        "cross-units",
        quote="Good ideas still need feedback from customers.",
        sources=["Earlier. Good ideas still", "need feedback", "from customers. Later."],
    )
    add(
        "select",
        "empty-middle",
        quote="Good ideas still need feedback.",
        sources=["Good ideas", "", "still need feedback."],
    )
    for length in [0, 1, 11, 12, 799, 800, 801]:
        add("select", f"length-{length}", quote="字" * length, sources=["字" * length])
    for index, value in enumerate([None, True, 12, [], {}, "。" * 12, " " * 12]):
        add("select", f"bad-{index}", quote=value, sources=[raw])
    for index, text in enumerate(
        ["😀" * 12, "e\u0301" * 6, "é" * 6, "👩‍💻" * 6, "a\u200bb" * 6, "\u001c字" * 12]
    ):
        add("select", f"unicode-{index}", quote=text, sources=[text])
    for name, selected, sources in [
        ("overlap", "字" * 12, ["字" * 13]),
        ("duplicate", quote, [quote, quote]),
        ("noncontiguous", "Good ideas need feedback", ["Good ideas still need feedback"]),
        ("english-join", "Goodideas still need feedback", ["Good ideas still need feedback"]),
        ("decimal", "Costs increased to 35% today", ["Costs increased to 3.5% today"]),
        ("canonical", "é" * 12, ["e\u0301" * 12]),
        ("no-source", quote, []),
    ]:
        add("select", name, quote=selected, sources=sources)
    for index, (start, end, sources) in enumerate(
        [
            ("Good ideas", "feedback", ["Good ideas still need feedback. Next thought."]),
            ("产 品", "健康状况", [raw]),
            ("ideas", "ideas", ["Good ideas are here."]),
            (None, "feedback", []),
            (" ", "feedback", []),
            ("。", "。", [quote]),
            ("Good", "feedback", ["Good ideas need feedback. Good ideas."]),
            ("feedback", "Good", ["Good ideas need feedback."]),
            ("Good", "feedback", ["Good ideas need feedback. More feedback."]),
        ]
    ):
        add("between", str(index), start=start, end=end, sources=sources)
    for index, (text, edits) in enumerate(
        [
            (
                "成本。仍然会上升，",
                [{"after": "成本", "mark": ""}, {"after": "上升", "mark": "。"}],
            ),
            ("Models become, you know, useful.", [{"after": "become,", "mark": ""}]),
            ("基础投入不止一。分钱。", [{"after": "一。", "mark": ""}]),
            ("增长3.5%", [{"after": "3", "mark": ""}]),
            ("业务业务", [{"after": "业务", "mark": "。"}]),
            ("原文", [{"after": "原文", "mark": "已经"}]),
            ("原文", [{"after": "原文", "mark": "。。。。"}]),
            ("原文", [{"after": "", "mark": ""}]),
            ("原文", [{"after": "原文", "mark": "。", "extra": 1}]),
            ("原文", [None]),
            ("原文", {}),
            ("原文", []),
            ("a a a", [{"after": "a a", "mark": "。"}]),
        ]
    ):
        add("punctuate", str(index), text=text, edits=edits)
    source = "We, you know, need to, to keep the difficult conditions, not remove them."
    edits = [
        {"source": "you know, ", "target": "", "kind": "filler"},
        {"source": "to, to", "target": "to", "kind": "repetition"},
    ]
    add("clean", "sequential-audit", text=source, edits=edits)
    for index, (text, removed, replacement, kind) in enumerate(
        [
            ("Unlike other products", "like", "", "filler"),
            ("not not approved", "not not", "not", "repetition"),
            ("might be approved", "might", "", "filler"),
            ("33 results", "33", "3", "repetition"),
            ("不不可以这样", "不不", "不", "repetition"),
            ("We we care", "We we", "we", "repetition"),
            ("we we care", "we we", "we", "repetition"),
            ("the CE O cares", "CE O", "CEO", "word_boundary"),
            ("the CE O cares", "CE O", "CTO", "word_boundary"),
            ("kind of clear", "kind of", "", "filler"),
            ("中文嗯English", "嗯", "", "filler"),
            ("嗯-内容", "嗯-", "", "filler"),
            ("A\u001cB", "A\u001cB", "AB", "word_boundary"),
            ("like liked", "like", "", "filler"),
        ]
    ):
        add(
            "clean",
            str(index),
            text=text,
            edits=[dict(source=removed, target=replacement, kind=kind)],
        )
    for index, occurrence in enumerate([None, True, 1.0, 0, -1, 1, 2, 3, "2", 2**63]):
        add(
            "clean",
            f"occurrence-{index}",
            text="you know, you know, the idea",
            edits=[dict(source="you know, ", target="", kind="filler", occurrence=occurrence)],
        )
    for index, value in enumerate(
        [
            None,
            {},
            [None],
            [{}],
            [dict(source="", target="", kind="filler")],
            [dict(source="uh", target="", kind="unknown")],
            [dict(source="uh", target="", kind="filler", extra=1)],
        ]
    ):
        add("clean", f"malformed-{index}", text="uh complete source thought", edits=value)
    displays = [
        (
            "So I think you can pay lip service and say that you care, or, "
            "you know, you can be like, you know, we actually care.",
            "So I think you can pay lip service and say that you care, "
            "or you can be: we actually care.",
        ),
        (
            "当时公司的 CE O 说，嗯，我我只能解释规则，但不能改变决定。",
            "当时公司的 CEO 说，我只能解释规则，但不能改变决定。",
        ),
        ("you know, you can keep the source", "you can keep the source"),
        ("I mean, I mean that it works", "I mean that it works"),
        ("three three offers still remain", "three offers still remain"),
        ("We might only accept three offers", "We accept three offers"),
        ("I think the original conclusion matters", "The original conclusion matters"),
        ("Costs increased to 3.5% today", "Costs increased to 35% today"),
        ("This source keeps its entire ending", "This source keeps"),
        ("原来的结论不不允许改变任何一个条件", "原来的结论不允许改变任何一个条件"),
        ("A B C D E F is an acronym", "ABCDEF is an acronym"),
        ("你好 😀 this is the complete source", "你好 this is the complete source"),
        ("We can keep these words", "WE CAN KEEP THESE WORDS"),
        ("αβγ this is original", "αβγ this is original"),
        ("uh, we we we keep all these words", "we keep all these words"),
    ]
    for index, (original, display) in enumerate(displays):
        add("display", str(index), source=original, display=display)
        add(
            "render",
            f"display-{index}",
            sources=[original],
            item=dict(quote=original, display_quote=display),
        )
    for index, value in enumerate([None, True, 12, [], "short", "。" * 12]):
        add("display", f"malformed-{index}", source=source, display=value)
    add("render", "plain", sources=[raw], item=dict(quote=quote))
    add(
        "render",
        "punctuation-alone-ignored",
        sources=[raw],
        item=dict(quote=quote, punctuation_edits=None),
    )
    add(
        "render",
        "explicit-cleanup",
        sources=[source],
        item=dict(
            quote=source, cleanup_edits=edits, punctuation_edits=[dict(after="We,", mark=" ")]
        ),
    )
    add(
        "render",
        "cleanup-too-short",
        sources=["you know you know"],
        item=dict(
            quote="you know you know",
            cleanup_edits=[dict(source="you know you know", target="you know", kind="repetition")],
        ),
    )
    for index, value in enumerate(
        [None, "short", "字" * 801, "这个编辑器可能让新手少做几次选择，但尚未完成测试。"]
    ):
        add(
            "render",
            f"faithful-{index}",
            sources=[quote],
            item=dict(
                quote=quote, display_mode="faithful_edit", display_quote=value, cleanup_edits=None
            ),
        )
    add(
        "render",
        "faithful-cannot-invent-source",
        sources=[raw],
        item=dict(
            quote="这段话从来没有在原始录音中出现过",
            display_mode="faithful_edit",
            display_quote=quote,
        ),
    )
    add(
        "render",
        "display-precedence",
        sources=[source],
        item=dict(quote=source, display_quote=source, cleanup_edits=None, punctuation_edits=None),
    )
    for index, text in enumerate(
        [
            "We, you know, need to, to keep the difficult conditions, not remove them.",
            "当时公司的 CE O 说，嗯，我我只能解释规则，但不能改变决定。",
            "you know the answer but you might not agree.",
            "it is like a real example and only a possibility.",
            "everyone everyone matters and 人人都可以慢慢地学习。",
            "three three offers are still not accepted.",
            "uh, this is a complete original thought.",
            "Uh\u001cthis is a complete original thought.",
            "we we we keep all the original conditions.",
            "我们我们必须保留所有原始条件不能随意改变。",
            "我我我们必须保留所有原始条件不能随意改变。",
            "就是就是需要保留这句话里的全部限制条件。",
            "“The original statement has no closing quote.",
            "The original statement has no opening quote.”",
            "“The statement retains balanced quotation marks.”",
            "Hello,, ,， world, this remains the original text.",
            "A I and G P U keep the original meaning.",
            "X Y Z is an unknown acronym in this quote.",
            "The CE O and C T O agree with the API.",
            "嗯，原来的条件依然存在不能删掉任何限制。",
            "哎呀，原来的条件依然存在不能删掉任何限制。",
            "呀，原来的条件依然存在不能删掉任何限制。",
            "An under_score and emoji 😀 remain unsupported.",
            "e\u0301uh, this remains the original text.",
            "短句",
            "",
            "。" * 12,
        ]
    ):
        add("clean_selected", str(index), text=text)
    candidate_sources = [
        [],
        [""],
        ["short sentence."],
        ["Good ideas still need useful feedback from customers."],
        ["First we must keep every condition. Then we can consider the next option."],
        ["A run on thought, with useful context, and the complete conclusion."],
        ["Growth was 3.5 percent, not 35 percent. The distinction matters for this source."],
        ["本次讨论提出了一个明确的条件，所有后续行动必须遵守原来的限制。下一段有独立的结论。"],
        ["Earlier words. Good ideas still", "need feedback from customers. Later words."],
        ["同一个段落强调必须保留所有原始条件。", "同一个段落强调必须保留所有原始条件。"],
        ["A complete thought with six words; another complete thought with six words!"],
        ["“A complete sentence includes its closing quote.”"],
        ["A complete source has no final punctuation"],
        ["A sentence ends at numeric value 3.5."],
        [" ", "The source position is not renumbered after empty text.", ""],
        ["word " * 45 + ". A shorter complete thought can still follow."],
        ["字" * 86 + "。不同的短句同样必须保留所有来源信息。"],
        ["The\u001csource\u0085still\u3000uses\tPython whitespace boundaries."],
    ]
    for index, sources in enumerate(candidate_sources):
        for sentences_only in [False, True]:
            add(
                "candidates",
                f"{index}-{sentences_only}",
                sources=sources,
                indices=[2 + i * 3 for i in range(len(sources))],
                sentences_only=sentences_only,
            )
    return result


def build_fixture():
    return {
        "version": "production-highlight-v1",
        "cases": cases(),
        "source_sha256": {
            path: hashlib.sha256((ROOT / path).read_bytes()).hexdigest() for path in SOURCES
        },
    }


def fixture_bytes():
    return (
        json.dumps(build_fixture(), ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False)
        + chr(10)
    ).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = fixture_bytes()
    if args.check:
        if not TARGET.exists() or TARGET.read_bytes() != payload:
            raise SystemExit("Highlight fixture drift; review production and Swift parity")
    else:
        TARGET.write_bytes(payload)
    print(f"Highlight fixtures verified: {len(build_fixture()['cases'])} cases")


if __name__ == "__main__":
    main()
