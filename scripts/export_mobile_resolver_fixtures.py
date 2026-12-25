"""Freeze production reading materialization and complete source resolution, without providers."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from copy import deepcopy
from pathlib import Path

from podcast_news_lab.episodes.knowledge_spine import assemble_spine_output, validate_spine_plan
from podcast_news_lab.episodes.knowledge_spine_evidence import (
    materialize_reading_output,
    resolve_spine_evidence,
)

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/SpineEvidenceParity.json"
SOURCES = [
    "src/podcast_news_lab/episodes/knowledge_spine_evidence.py",
    "src/podcast_news_lab/episodes/knowledge_evidence_excerpt.py",
    "src/podcast_news_lab/episodes/knowledge_highlights.py",
    "src/podcast_news_lab/episodes/knowledge_spine.py",
    "src/podcast_news_lab/episodes/knowledge_chapters.py",
]


def base():
    segments = [
        {
            "id": "s0",
            "text": "  背景说明完整保留，但不能替代实际结论的来源。  ",
            "start_seconds": 1.5,
        },
        {
            "id": "s1",
            "text": "前面的铺垫。只有部分城市的门店开始调整，尚未完成所有审批。另一个话题。",
            "start_seconds": 9,
        },
        {
            "id": "s2",
            "text": "Good ideas still need useful feedback from customers.",
            "start_seconds": 20,
        },
        {
            "id": "s3",
            "text": "Later source material retains all original constraints.",
            "start_seconds": 40,
        },
    ]
    chapters = [
        dict(
            title=f"Chapter {i}",
            preview=f"Original chapter {i} preview.",
            start_source_index=i * 2,
            end_source_index=i * 2 + 1,
            topics=[
                dict(
                    title=f"Topic {i}",
                    focus="Original source focus.",
                    start_source_index=i * 2,
                    end_source_index=i * 2 + 1,
                )
            ],
        )
        for i in range(2)
    ]
    draft = {
        "summary": "Original summary.",
        "summary_source_indices": [0, 2],
        "takeaways": [dict(text="  Original takeaway.  ", source_indices=[0, 2])],
        "mindmap": {
            "children": [
                dict(
                    chapter_index=i,
                    children=[
                        dict(
                            topic_index=0,
                            children=[
                                dict(name=f"Original fact {i}.", source_indices=[i * 2, i * 2 + 1])
                            ],
                        )
                    ],
                )
                for i in range(2)
            ]
        },
        "qa": [
            dict(
                question="What changed?",
                answer="The original scope remains.",
                source_indices=[0, 2],
            )
        ],
        "keywords": [dict(term="Scope", description="Original scope limits.", source_indices=[1])],
        "highlights": [
            dict(
                quote="只有部分城市的门店开始调整，尚未完成所有审批。",
                reason="Original conditions.",
                source_indices=[0, 1],
            )
        ],
        "coverage": [],
    }
    return dict(draft=draft, plan=dict(chapters=chapters), segments=segments)


def assemble(raw, plan, segments):
    return assemble_spine_output(
        raw,
        plan,
        episode_title="Synthetic episode",
        segments=segments,
        transcript=" ".join(row["text"] for row in segments),
    )


def evaluate(operation, args):
    if operation == "materialize":
        return materialize_reading_output(args["draft"], args["segments"])
    if operation == "resolve":
        return resolve_spine_evidence(
            args["assembled"], args["raw"], args["plan"], args["segments"]
        )
    locked = validate_spine_plan(args["plan"], args["segments"])
    raw = materialize_reading_output(args["draft"], args["segments"])
    return resolve_spine_evidence(
        assemble(raw, locked, args["segments"]), raw, locked, args["segments"]
    )


def native_error(error):
    # Native retains field/window but does not echo arbitrary invalid model JSON into diagnostics.
    match = re.fullmatch(
        r"(.+) source indices .* lie outside permitted window (\[-?\d+, -?\d+\])", error or ""
    )
    return f"{match[1]} source indices lie outside permitted window {match[2]}" if match else error


def build_cases():
    cases = []

    def add(operation, name, change=lambda _: None):
        args = base()
        if operation == "resolve":
            args["raw"] = materialize_reading_output(args.pop("draft"), args["segments"])
            args["assembled"] = assemble(args["raw"], args["plan"], args["segments"])
        change(args)
        before = deepcopy(args)
        try:
            output, error = evaluate(operation, deepcopy(args)), None
        except ValueError as exc:
            output, error = None, str(exc)
        assert args == before
        cases.append(
            dict(
                operation=operation,
                name=f"{operation}-{name}",
                arguments=args,
                output=output,
                error=error,
                native_error=native_error(error),
            )
        )

    def raw_fact(args, chapter=0):
        return args["raw"]["mindmap"]["children"][chapter]["children"][0]["children"][0]

    def output_fact(args):
        return args["assembled"]["mindmap"]["children"][0]["children"][0]["children"][0]

    add("materialize", "ordinary")
    for index, indices in enumerate(
        [None, [], [True], [False], [0.0], ["0"], [-1], [4], [0, 0], [3, 0], [0, 3]]
    ):
        for field in ["summary", "takeaway", "highlight"]:

            def change(args, indices=indices, field=field):
                if field == "summary":
                    args["draft"]["summary_source_indices"] = indices
                else:
                    args["draft"]["takeaways" if field == "takeaway" else "highlights"][0][
                        "source_indices"
                    ] = indices

            add("materialize", f"{field}-indices-{index}", change)
    for index, value in enumerate(
        [None, [], {}, [None], [{}], [{"text": " \t ", "source_indices": [0]}]]
    ):
        add("materialize", f"takeaways-{index}", lambda a, v=value: a["draft"].update(takeaways=v))
    for index, text in enumerate(
        [" 中 文\u001c字 ， 保留 标点 ", "한 글 English  words", "前 文\u200b原 文", "é e\u0301 😀"]
    ):

        def fallback(args, text=text):
            args["segments"][0]["text"] = text
            args["draft"]["highlights"] = [
                dict(source_indices=[0, 1], text="Must be replaced", reason="Source")
            ]

        add("materialize", f"full-source-{index}", fallback)
    add("materialize", "null-highlights", lambda a: a["draft"].update(highlights=None))
    add("materialize", "missing-highlights", lambda a: a["draft"].pop("highlights"))
    add("materialize", "null-quote", lambda a: a["draft"]["highlights"][0].update(quote=None))
    add("resolve", "ordinary")
    for index, indices in enumerate(
        [None, [], [True], [0.0], ["0"], [None], [-1], [2], [999], [0, 0], [1, 0], [1]]
    ):
        add(
            "resolve",
            f"fact-indices-{index}",
            lambda a, v=indices: raw_fact(a).update(source_indices=v),
        )
    for key in ["source_quote", "source_evidence", "source_quote_kind", "source_segment_ids"]:
        for field in ["fact", "qa", "keywords", "highlights"]:

            def forged(args, key=key, field=field):
                (raw_fact(args) if field == "fact" else args["raw"][field][0])[key] = None

            add("resolve", f"authored-{field}-{key}", forged)
    for key in ["source_evidence", "source_quote_kind"]:
        add("resolve", f"assembled-{key}", lambda a, k=key: output_fact(a).update({k: None}))
    for index, text in enumerate(
        ["", " \t\u001c ", "短句", "字" * 801, "e\u0301" * 6, "é" * 6, "😀" * 12]
    ):

        def changed_source(args, text=text):
            args["segments"][0]["text"] = text
            args["raw"]["highlights"] = []
            args["assembled"]["highlights"] = []

        add("resolve", f"source-{index}", changed_source)

    def short_only(args):
        args["segments"][0]["text"] = "短句"
        raw_fact(args)["source_indices"] = [0]

    add("resolve", "cannot-borrow-unselected", short_only)
    for index, identity in enumerate(["", " ", "s1", "e\u0301"]):
        add("resolve", f"source-id-{index}", lambda a, v=identity: a["segments"][0].update(id=v))
    for index, timestamp in enumerate([None, True, -1, "legacy", 2**53 + 1]):
        add(
            "resolve",
            f"source-time-{index}",
            lambda a, v=timestamp: a["segments"][0].update(start_seconds=v),
        )
    for field, required in [("qa", "question"), ("keywords", "term"), ("highlights", "reason")]:
        add(
            "resolve",
            f"{field}-missing",
            lambda a, f=field, k=required: a["assembled"][f][0].pop(k),
        )
        add(
            "resolve",
            f"{field}-blank",
            lambda a, f=field, k=required: a["assembled"][f][0].update({k: " \u001c "}),
        )
        add(
            "resolve",
            f"{field}-not-object",
            lambda a, f=field: a["assembled"][f].__setitem__(0, None),
        )
        add(
            "resolve",
            f"{field}-raw-not-object",
            lambda a, f=field: a["raw"][f].__setitem__(0, None),
        )
        add(
            "resolve",
            f"{field}-longer-raw",
            lambda a, f=field: a["raw"][f].append(deepcopy(a["raw"][f][0])),
        )
        add("resolve", f"{field}-shorter-raw", lambda a, f=field: a["raw"][f].clear())
    add(
        "resolve",
        "fact-longer-raw",
        lambda a: a["raw"]["mindmap"]["children"][0]["children"][0]["children"].append(
            deepcopy(raw_fact(a))
        ),
    )
    add(
        "resolve",
        "fact-shorter-raw",
        lambda a: a["raw"]["mindmap"]["children"][0]["children"][0]["children"].clear(),
    )
    for index, context in enumerate([None, [], [True], [0.0], [-1], [4], [2, 0, 2], [3]]):

        def faithful(args, context=context):
            args["raw"]["highlights"][0].update(
                display_mode="faithful_edit",
                display_quote="目前只有部分城市开始调整，而且还没有完成所有审批。",
                display_context_indices=context,
            )

        add("resolve", f"faithful-context-{index}", faithful)

    def faithful_default(args):
        args["draft"]["highlights"][0].update(
            display_mode="faithful_edit",
            display_quote="目前只有部分城市开始调整，而且还没有完成所有审批。",
        )

    add("pipeline", "ordinary")
    add("pipeline", "faithful-default", faithful_default)

    def grouped(args):
        for chapter in args["plan"]["chapters"]:
            chapter["group"] = "Part One"

    add("pipeline", "grouped", grouped)

    def separate_groups(args):
        for index, chapter in enumerate(args["plan"]["chapters"]):
            chapter["group"] = f"Part {index}"

    add("pipeline", "separate-groups", separate_groups)

    def cross_quote(args):
        args["draft"]["highlights"] = [
            dict(
                quote=(
                    "Good ideas still need useful feedback from customers. "
                    "Later source material retains all original constraints."
                ),
                reason="Two contiguous original units.",
                source_indices=[2, 3],
            )
        ]

    add("pipeline", "cross-unit-highlight", cross_quote)

    def cleaned(args):
        source = "We, you know, need to, to keep the difficult conditions, not remove them."
        args["segments"][2]["text"] = source
        args["draft"]["highlights"] = [
            dict(
                quote=source,
                reason="Original conditions.",
                source_indices=[2],
                cleanup_edits=[
                    dict(source="you know, ", target="", kind="filler"),
                    dict(source="to, to", target="to", kind="repetition"),
                ],
                punctuation_edits=[dict(after="We,", mark=" ")],
            )
        ]

    add("pipeline", "explicit-cleanup", cleaned)

    def display(args):
        cleaned(args)
        args["draft"]["highlights"][0]["display_quote"] = (
            "We need to keep the difficult conditions, not remove them."
        )

    add("pipeline", "token-display", display)

    def no_quote(args):
        args["draft"]["highlights"][0].pop("quote")

    add("pipeline", "full-source-fallback", no_quote)
    return cases


def build_fixture():
    return {
        "version": "production-spine-evidence-v1",
        "cases": build_cases(),
        "source_sha256": {
            path: hashlib.sha256((ROOT / path).read_bytes()).hexdigest() for path in SOURCES
        },
    }


def fixture_bytes():
    return (
        json.dumps(build_fixture(), ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False)
        + chr(10)
    ).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    content = fixture_bytes()
    if args.check:
        if not TARGET.exists() or TARGET.read_bytes() != content:
            raise SystemExit("Resolver fixture drift; review production and Native parity")
    else:
        TARGET.write_bytes(content)
    print(f"Spine evidence fixtures verified: {len(build_fixture()['cases'])} cases")


if __name__ == "__main__":
    main()
