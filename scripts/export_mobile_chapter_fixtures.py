"""Build-time, synthetic Python chapter validator fixtures; no user data or calls."""

from __future__ import annotations

import argparse
import hashlib
import json
from copy import deepcopy
from pathlib import Path

from podcast_news_lab.episodes.knowledge_chapters import validate_chapter_identity

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "src/podcast_news_lab/episodes/knowledge_chapters.py"
TARGET = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/ChapterIdentityParity.json"


def sample():
    return {
        "outline": [{"title": "News 新闻", "start_seconds": 0, "preview": "Preview"}],
        "mindmap": {
            "name": "Episode",
            "children": [{"name": "News 新闻", "timestamp": 0, "children": ["Fact 事实"]}],
        },
        "future_field": {"preserve": [False, 3, "原文"]},
    }


def build_fixture():
    cases = []

    def add(name, output, *, strict=False, times=None):
        before = deepcopy(output)
        try:
            result = validate_chapter_identity(
                output,
                allowed_times=None if times is None else set(times),
                require_three_level=strict,
            )
            assert result == before and output == before
            error = None
        except ValueError as exc:
            error = str(exc)
        cases.append(
            {
                "name": name,
                "output": deepcopy(output),
                "strict": strict,
                "allowed_times": times,
                "error": error,
            }
        )

    def mutate(name, path, value, *, base=None, remove=False, **options):
        output = deepcopy(base if base is not None else sample())
        node = output
        for key in path[:-1]:
            node = node[key]
        if remove:
            del node[path[-1]]
        else:
            node[path[-1]] = value
        add(name, output, **options)

    chapter = ["mindmap", "children", 0]
    add("basic", sample())
    add("allowed-time", sample(), times=[0])
    add("unknown-source", sample(), times=[99])
    add("empty-source", sample(), times=[])
    add("strict-direct-leaf", sample(), strict=True)
    strict = sample()
    strict["mindmap"]["children"][0]["kind"] = "chapter"
    strict["mindmap"]["children"][0]["children"] = [
        {"name": "Topic 主题", "children": ["Fact", {"name": "命名事实", "kind": None}]}
    ]
    add("strict-valid", strict, strict=True)
    for name, path, value in [
        ("strict-no-topics", chapter + ["children"], []),
        ("strict-topic-marker", chapter + ["children", 0, "kind"], "chapter"),
        ("strict-topic-no-facts", chapter + ["children", 0, "children"], []),
        ("strict-nested-fact", chapter + ["children", 0, "children", 1, "children"], []),
        ("strict-null-fact-children", chapter + ["children", 0, "children", 1, "children"], None),
        ("strict-fact-marker", chapter + ["children", 0, "children", 1, "kind"], "chapter"),
        ("strict-empty-fact", chapter + ["children", 0, "children", 0], " \t"),
    ]:
        mutate(name, path, value, base=strict, strict=True)
    for field, value in [
        ("title", "different"),
        ("title", None),
        ("group", "Part"),
        ("group", False),
        ("preview", None),
        ("start_seconds", 1),
    ]:
        mutate(f"outline-{field}-{value}", ["outline", 0, field], value)
    mutate("empty-preview-valid", ["outline", 0, "preview"], "")
    mutate("outline-count", ["outline"], [])
    mutate("outline-not-array", ["outline"], {})
    mutate("outline-item-not-object", ["outline", 0], "News 新闻")
    for index, value in enumerate(
        [
            None,
            {},
            [3],
            [""],
            [{"name": "Fact", "children": {}}],
            [{"name": "Part", "kind": "group"}],
        ]
    ):
        mutate(f"bad-facts-{index}", chapter + ["children"], value)
    mutate(
        "recursive-facts-valid",
        chapter + ["children"],
        [{"name": "Nested", "children": [{"name": "More", "children": ["Fact"]}]}],
    )
    mutate("missing-facts-valid", chapter + ["children"], None, remove=True)
    mutate("null-kind-valid", chapter + ["kind"], None)
    mutate("unknown-kind", chapter + ["kind"], "part")
    mutate("empty-chapter", chapter + ["name"], " \u001c\u3000")
    mutate("nonobject-mindmap", ["mindmap"], [])
    mutate("null-roots", ["mindmap", "children"], None)
    mutate("nonobject-root", chapter, "Chapter")
    empty = {"mindmap": {}, "outline": []}
    add("empty-valid", empty, strict=True)
    for index, value in enumerate([None, 0.25, -1, True, "00:10", False]):
        output = sample()
        output["outline"][0]["start_seconds"] = value
        output["mindmap"]["children"][0]["timestamp"] = value
        add(f"time-{index}", output)
    mutate("boolean-outline-vs-zero", ["outline", 0, "start_seconds"], False)
    mutate("boolean-node-vs-zero", chapter + ["timestamp"], False)
    output = sample()
    output["outline"][0].pop("start_seconds")
    output["mindmap"]["children"][0].pop("timestamp")
    add("missing-times", output, times=[])
    for point in [
        9,
        13,
        28,
        31,
        32,
        0x85,
        0xA0,
        0x1680,
        0x2000,
        0x200A,
        0x2028,
        0x2029,
        0x202F,
        0x205F,
        0x3000,
    ]:
        mutate(f"python-whitespace-{point}", chapter + ["name"], chr(point))
    for name in ["e\u0301", "👩🏽‍💻中文", "\u200b"]:
        output = sample()
        output["outline"][0]["title"] = name
        output["mindmap"]["children"][0]["name"] = name
        add(f"unicode-{name}", output)
    output["outline"][0]["title"] = "é"
    output["mindmap"]["children"][0]["name"] = "e\u0301"
    add("unicode-normalization-not-identity", output)
    grouped = deepcopy(strict)
    grouped["outline"][0]["group"] = "Part 一"
    grouped["mindmap"]["children"] = [
        {
            "name": "Part 一",
            "kind": "group",
            "timestamp": 0,
            "children": grouped["mindmap"]["children"],
        }
    ]
    add("grouped-strict-valid", grouped, strict=True)
    for name, path, value in [
        ("empty-group", chapter + ["children"], []),
        ("group-child-scalar", chapter + ["children", 0], "Chapter"),
        ("empty-group-chapter", chapter + ["children", 0, "name"], ""),
        ("nested-group", chapter + ["children", 0, "kind"], "group"),
        ("group-time-mismatch", chapter + ["timestamp"], 1),
        ("group-boolean-time", chapter + ["timestamp"], False),
        ("group-invalid-time", chapter + ["timestamp"], -1),
        ("group-normalization-mismatch", ["outline", 0, "group"], "different"),
    ]:
        mutate(name, path, value, base=grouped)
    mixed = deepcopy(grouped)
    mixed["mindmap"]["children"].extend(sample()["mindmap"]["children"])
    add("mixed-groups", mixed)
    for name, times in [
        ("ordered", [0, 10, 20]),
        ("equal-times", [0, 0, 0]),
        ("reverse", [2, 1, 0]),
        ("unknown-between", [2, None, 1]),
        ("unknown-between-valid", [0, None, 10]),
        ("precise-integer-order", [2**53 + 1, 2**53, None]),
        ("precise-integer-valid", [2**53, 2**53 + 1, None]),
        ("long-episode", list(range(0, 1500, 100))),
    ]:
        output = {"mindmap": {"children": []}, "outline": []}
        for index, timestamp in enumerate(times):
            output["mindmap"]["children"].append(
                {"name": str(index), "timestamp": timestamp, "children": ["Fact"]}
            )
            output["outline"].append(
                {"title": str(index), "start_seconds": timestamp, "preview": ""}
            )
        add(name, output)
    # A Part remains a container: retain every chapter, not just its first child.
    for item in output["outline"]:
        item["group"] = "Part"
    output["mindmap"]["children"] = [
        {"name": "Part", "kind": "group", "timestamp": 0, "children": output["mindmap"]["children"]}
    ]
    add("long-grouped-episode", output)
    return {
        "format_version": 1,
        "source": SOURCE,
        "source_sha256": hashlib.sha256((ROOT / SOURCE).read_bytes()).hexdigest(),
        "cases": cases,
    }


def fixture_bytes():
    return (
        json.dumps(build_fixture(), ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False)
        + "\n"
    ).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = fixture_bytes()
    if args.check:
        if not TARGET.exists() or TARGET.read_bytes() != payload:
            raise SystemExit("Chapter fixture drift; regenerate and review Python/Swift parity")
    else:
        TARGET.parent.mkdir(parents=True, exist_ok=True)
        TARGET.write_bytes(payload)
    print(f"Chapter fixtures verified: {len(build_fixture()['cases'])} synthetic cases")


if __name__ == "__main__":
    main()
