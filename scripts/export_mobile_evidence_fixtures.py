"""Freeze production excerpt/context rules with synthetic data; no provider calls."""

from __future__ import annotations

import argparse
import hashlib
import json
from copy import deepcopy
from pathlib import Path

from podcast_news_lab.episodes.knowledge_evidence_excerpt import attach_evidence_excerpt
from podcast_news_lab.episodes.knowledge_spine import (
    build_spine_source_catalog,
    validate_spine_plan,
)
from podcast_news_lab.episodes.knowledge_spine_evidence import reading_draft_with_sources
from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/EvidenceContextParity.json"
SOURCES = [
    "src/podcast_news_lab/episodes/knowledge_evidence_excerpt.py",
    "src/podcast_news_lab/episodes/knowledge_spine_evidence.py",
    "src/podcast_news_lab/episodes/knowledge_spine.py",
    "src/podcast_news_lab/episodes/knowledge_spine_service.py",
]


def source_unit(text="  Complete original source text.  ", *, owner=None):
    return {
        "text": text,
        "start_seconds": 1.5,
        "_source_segment_ids": ["synthetic-source-0"],
        "_owner_topic": [0, 1] if owner is None else owner,
    }


def excerpt_cases():
    cases = []

    def add(name, *, rows=None, item=None, index=0):
        rows = [source_unit()] if rows is None else deepcopy(rows)
        item = {"name": "Original fact"} if item is None else deepcopy(item)
        before = deepcopy(rows)
        output = deepcopy(item)
        try:
            attach_evidence_excerpt(output, rows, field="fact 0/0/0", display_unit_index=index)
            error = None
        except ValueError as exc:
            output, error = None, str(exc)
        assert rows == before
        cases.append(
            {
                "name": name,
                "item": item,
                "rows": rows,
                "index": index,
                "field": "fact 0/0/0",
                "output": output,
                "error": error,
            }
        )

    add("original-text")
    add("episode-owner", rows=[source_unit(owner=["episode"])])
    add(
        "all-support-preserved",
        rows=[source_unit("短"), source_unit("原" * 900), source_unit()],
        index=2,
    )
    add("aggregate-over-800", rows=[source_unit("证" * 800), source_unit("据" * 800)])
    add("empty-unselected-retained", rows=[source_unit(), source_unit("")])
    for length in [0, 1, 11, 12, 799, 800, 801, 1000]:
        add(f"length-{length}", rows=[source_unit("原" * length)])
    for index, text in enumerate(
        [
            "e\u0301" * 6,
            "é" * 6,
            "😀" * 12,
            "🇨🇳" * 6,
            "a\u200bb" * 4,
            "a\ufeffb" * 4,
            "一 二 三 四 五 六 七 八 九 十 甲 乙",
            " \tExact internal   spaces\nremain unchanged.\r ",
        ]
    ):
        add(f"unicode-{index}", rows=[source_unit(text)])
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
    ]
    for scalar in whitespace:
        space = chr(scalar)
        add(
            f"whitespace-{scalar:x}", rows=[source_unit(space + space.join("abcdefghijkl") + space)]
        )
    for index, anchor in enumerate(
        [True, False, 0.0, 1.5, -1, 1, "0", None, [], {}, 2**63, 10**30]
    ):
        add(f"invalid-anchor-{index}", index=anchor)
    add("no-support", rows=[])
    add("reject-long-selected-not-truncated", rows=[source_unit("原" * 801), source_unit()])
    for key in ["source_evidence", "source_quote_kind"]:
        for index, value in enumerate([None, {}, "forged"]):
            add(f"forgery-{key}-{index}", item={key: value})
    add("forgery-before-invalid-index", item={"source_evidence": None}, index=-1)
    add(
        "replace-display-not-support",
        item={
            "name": "Fact",
            "source_quote": "model display",
            "display_source_index": 999,
            "source_indices": [3, 1],
            "custom": {"text": "retained", "enabled": False},
        },
    )
    row = source_unit()
    row["_source_segment_ids"] = ["source-a", "source-b", "source-a"]
    row["start_seconds"] = None
    add("multiple-ids-and-null-time", rows=[row])
    return cases


def context_cases():
    segments = [
        {
            "id": f"synthetic-source-{i}",
            "text": f"  Original {i} 原 文 e\u0301 👩‍💻  ",
            "start_seconds": i * 2.5,
        }
        for i in range(6)
    ]

    def plan(start=1, end=3):
        return {
            "chapters": [
                {
                    "title": "Chapter",
                    "preview": "Original preview.",
                    "start_source_index": start,
                    "end_source_index": end,
                    "topics": [
                        {
                            "title": "Topic",
                            "focus": "Focus",
                            "start_source_index": start,
                            "end_source_index": end,
                        }
                    ],
                }
            ]
        }

    cases = []

    def add(name, draft, *, source=None, raw_plan=None):
        source = deepcopy(segments if source is None else source)
        locked = validate_spine_plan(plan() if raw_plan is None else raw_plan, source)
        before = deepcopy(draft)
        source_before = deepcopy(source)
        output = reading_draft_with_sources(draft, locked, source)
        assert draft == before and source == source_before
        cases.append(
            {
                "name": name,
                "draft": deepcopy(draft),
                "plan": locked,
                "segments": source,
                "output": output,
            }
        )

    add("empty-draft", {})
    for index, selected in enumerate(
        [
            [],
            [0],
            [5],
            [0, 5],
            [3, 1, 3],
            [True, False, 1.0, -1, 6, "2", None],
            [True, 2, False, 4.0, 5, 2, 2**63, []],
            list(range(6)),
        ]
    ):
        add(
            f"indices-{index}",
            {
                "summary_source_indices": selected,
                "takeaways": [{"text": "Claim", "source_indices": selected}],
            },
        )
    add(
        "recursive-all-claims",
        {
            "source_indices": [2],
            "summary_source_indices": [4],
            "mindmap": {
                "children": [
                    {"children": [{"children": [{"name": "Fact", "source_indices": [1, 3]}]}]}
                ]
            },
            "qa": [{"answer": "Answer", "source_indices": [5]}],
            "keywords": [{"source_indices": [0]}],
            "nested": [None, True, 7, "text", [{"source_indices": [2]}]],
        },
    )
    for index, summary in enumerate([None, False, 0, 0.0, "123", {"1": True}]):
        add(f"summary-empty-context-{index}", {"summary_source_indices": summary})
    for index, value in enumerate([None, True, 3, "2", {"source_indices": [1]}]):
        add(f"nonlist-no-annotation-{index}", {"source_indices": value, "source_context": "keep"})
    add(
        "overwrite-only-derived-context",
        {
            "source_indices": [0],
            "source_context": [{"text": "forged"}],
            "summary_source_context": [{"text": "forged"}],
            "chapter_previews_to_check": "forged",
            "untouched": {"source_context": "ordinary value"},
        },
    )
    add("first-chapter-boundary", {}, raw_plan=plan(0, 0))
    add("last-chapter-boundary", {}, raw_plan=plan(5, 5))
    add("single-source", {"source_indices": [0]}, source=segments[:1], raw_plan=plan(0, 0))
    groups = plan(0, 1)
    groups["chapters"] += plan(4, 5)["chapters"]
    add("multiple-chapter-previews", {}, raw_plan=groups)
    return cases


def catalog_cases():
    cases = []

    def add(name, texts, *, bound=120, timestamp=2.5, full=False):
        segments = [
            {"id": f"private-id-{i}", "text": text, "start_seconds": timestamp}
            for i, text in enumerate(texts)
        ]
        before = deepcopy(segments)
        try:
            output = build_spine_source_catalog(segments, excerpt_characters=bound)
            if full:
                # Exact production service projection controlled by the selected prompt constraint.
                output = [{**row, "text": segments[row["source_index"]]["text"]} for row in output]
            error = None
        except ValueError as exc:
            output, error = None, str(exc)
        assert segments == before
        cases.append(
            {
                "name": name,
                "segments": segments,
                "bound": bound,
                "full": full,
                "output": output,
                "error": error,
            }
        )

    add("ordinary", ["  Original source text.  "])
    add("positional-holes", ["", " \t ", "First", "", "Second"])
    add("empty", [])
    add("all-whitespace", ["", " \t ", "\u001c\u0085\u3000"])
    for bound in [-1, 0, 15, 16, 17, 120, 800, 2**63 - 1]:
        add(f"bound-{bound}", ["字 " * 900], bound=bound)
    for index, text in enumerate(
        [
            "e\u0301" * 20,
            "😀" * 25,
            "👩‍💻" * 15,
            "a\u200bb" * 20,
            "a\u001cb" * 20,
            "a\u0085b" * 20,
            "a\u3000b" * 20,
            " 1234567890123456   AFTER ",
            "123456789012345",
        ]
    ):
        add(f"unicode-boundary-{index}", [text], bound=16)
    for index, timestamp in enumerate([None, -1, True, False, "2.5", 0, 0.0, 2**53 + 1]):
        add(f"timestamp-{index}", ["Original"], timestamp=timestamp)
    add("full-original-not-trimmed", ["", "  原 文 " * 200, "  Tail.  "], full=True)
    add("full-still-validates-bound", ["Original"], bound=15, full=True)
    add("full-empty-still-rejected", ["   "], full=True)
    return cases


def build_fixture():
    return {
        "version": "production-evidence-context-v1",
        "source_sha256": {
            path: hashlib.sha256((ROOT / path).read_bytes()).hexdigest() for path in SOURCES
        },
        "excerpt_cases": excerpt_cases(),
        "context_cases": context_cases(),
        "catalog_cases": catalog_cases(),
        "production_plan_constraints": list(get_prompt("episode.knowledge.spine.plan").constraints),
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
            raise SystemExit("Evidence fixture drift; regenerate and review Python/Swift parity")
    else:
        TARGET.parent.mkdir(parents=True, exist_ok=True)
        TARGET.write_bytes(payload)
    fixture = build_fixture()
    print(
        f"Evidence fixtures verified: {len(fixture['excerpt_cases'])} excerpt, "
        f"{len(fixture['context_cases'])} context, {len(fixture['catalog_cases'])} catalog cases"
    )


if __name__ == "__main__":
    main()
