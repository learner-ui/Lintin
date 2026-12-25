"""Freeze synthetic production spine plan/outline results; never invoke a provider."""

from __future__ import annotations

import argparse
import hashlib
import json
from copy import deepcopy
from pathlib import Path

from podcast_news_lab.episodes.knowledge_spine import (
    assemble_spine_output,
    build_spine_outline,
    validate_spine_plan,
)
from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/SpinePlanParity.json"
SOURCES = [
    "src/podcast_news_lab/episodes/knowledge_spine.py",
    "src/podcast_news_lab/episodes/knowledge_spine_service.py",
]


def sample():
    return {
        "chapters": [
            {
                "title": "  Chapter 中文  ",
                "start_source_index": 0,
                "end_source_index": 2,
                "preview": "  连贯说明。  ",
                "topics": [
                    {
                        "title": " Topic ",
                        "focus": "Focus 内容",
                        "start_source_index": 0,
                        "end_source_index": 2,
                    }
                ],
            }
        ]
    }


def build_fixture():
    cases = []
    segments = [
        {"id": f"private-id-{i}", "start_seconds": i * 1.5, "text": f"Source {i}"} for i in range(6)
    ]

    def add(name, plan, *, source=None):
        source = deepcopy(segments if source is None else source)
        before = deepcopy(plan)
        try:
            normalized = validate_spine_plan(plan, source)
            outline = build_spine_outline(normalized, source)
            error = None
        except ValueError as exc:
            normalized, outline, error = None, None, str(exc)
        assert plan == before
        cases.append(
            {
                "name": name,
                "plan": deepcopy(plan),
                "segments": source,
                "normalized": normalized,
                "outline": outline,
                "error": error,
            }
        )

    def mutate(name, path, value=None, *, base=None, remove=False, **options):
        plan = deepcopy(sample() if base is None else base)
        node = plan
        for key in path[:-1]:
            node = node[key]
        if remove:
            del node[path[-1]]
        else:
            node[path[-1]] = value
        add(name, plan, **options)

    c = ["chapters", 0]
    t = c + ["topics", 0]
    add("editorial-preview", sample())
    add("nonobject-plan", [])
    add("missing-chapters", {})
    add("empty-transcript", sample(), source=[])
    for name, path, value in [
        ("null-chapters", ["chapters"], None),
        ("empty-chapters", ["chapters"], []),
        ("too-many-chapters", ["chapters"], sample()["chapters"] * 25),
        ("nonobject-chapter", c, "chapter"),
        ("blank-title", c + ["title"], "\u001c\u3000"),
        ("long-title", c + ["title"], "a" * 97),
        ("group-null", c + ["group"], None),
        ("blank-group", c + ["group"], " "),
        ("numeric-group", c + ["group"], 2),
        ("long-group", c + ["group"], "g" * 97),
        ("null-topics", c + ["topics"], None),
        ("empty-topics", c + ["topics"], []),
        ("too-many-topics", c + ["topics"], sample()["chapters"][0]["topics"] * 25),
        ("nonobject-topic", t, "topic"),
        ("topic-empty-title", t + ["title"], ""),
        ("topic-long-title", t + ["title"], "a" * 97),
        ("missing-focus", t + ["focus"], None),
        ("long-focus", t + ["focus"], "f" * 801),
        ("null-preview", c + ["preview"], None),
        ("long-preview", c + ["preview"], "p" * 2401),
        ("bad-summary-with-preview", t + ["summary_sentence"], None),
        ("long-summary", t + ["summary_sentence"], "s" * 1201),
    ]:
        mutate(name, path, value)
    for field, path in [
        ("chapter-start", c + ["start_source_index"]),
        ("chapter-end", c + ["end_source_index"]),
        ("topic-start", t + ["start_source_index"]),
        ("topic-end", t + ["end_source_index"]),
    ]:
        for index, value in enumerate([True, False, 0.0, 1.5, -1, 6, "0", None, 2**63]):
            mutate(f"{field}-bad-{index}", path, value)
    mutate("topic-after-chapter", t + ["end_source_index"], 3)
    mutate(
        "reversed-chapter",
        c + ["end_source_index"],
        0,
        base={"chapters": [{**sample()["chapters"][0], "start_source_index": 1}]},
    )
    mutate(
        "reversed-topic",
        t + ["start_source_index"],
        2,
        base={
            "chapters": [
                {
                    **sample()["chapters"][0],
                    "topics": [{**sample()["chapters"][0]["topics"][0], "end_source_index": 1}],
                }
            ]
        },
    )
    original = sample()
    original["chapters"][0].pop("preview")
    add("legacy-missing-summary", original)
    original["chapters"][0]["topics"][0]["summary_sentence"] = " Legacy sentence "
    add("legacy-summary", original)
    for punctuation in "。！？.!?;":
        mutate(
            f"sentence-end-{ord(punctuation)}",
            t + ["summary_sentence"],
            "Text" + punctuation,
            base=original,
        )
    with_extra = sample()
    with_extra["invented"] = 3
    with_extra["chapters"][0]["model_timestamp"] = 999
    with_extra["chapters"][0]["topics"][0]["extra"] = "ignored"
    add("normalize-only-owned-fields", with_extra)
    for count in [96, 97]:
        mutate(
            f"unicode-scalar-title-{count}",
            c + ["title"],
            "e\u0301" * (count // 2) + "x" * (count % 2),
        )
    for name, groups in [
        ("grouped", [" A ", "A", "B"]),
        ("mixed-groups", ["A", None, "A"]),
        ("nonadjacent-groups", ["A", "B", "A"]),
        ("unicode-distinct-groups", ["é", "e\u0301", "é"]),
        ("unicode-adjacent-groups", ["é", "é", "e\u0301"]),
    ]:
        plan = {"chapters": []}
        for group in groups:
            chapter = deepcopy(sample()["chapters"][0])
            chapter["group"] = group
            plan["chapters"].append(chapter)
        add(name, plan)
    backwards = sample()
    later = deepcopy(backwards["chapters"][0])
    later.update(start_source_index=3, end_source_index=5)
    later["topics"][0].update(start_source_index=3, end_source_index=5)
    backwards["chapters"].insert(0, later)
    add("backwards-chapters", backwards)
    topics = sample()
    topics["chapters"][0]["topics"] = [
        {**topics["chapters"][0]["topics"][0], "start_source_index": 1},
        topics["chapters"][0]["topics"][0],
    ]
    add("backwards-topics", topics)
    for name, profile in [
        ("null-profile", None),
        ("bad-format", {"format": "unknown"}),
        ("missing-reason", {"format": "interview"}),
        ("long-reason", {"format": "mixed", "reason": "r" * 801}),
    ]:
        mutate(name, ["editorial_profile"], profile)
    for format_name in ["news_digest", "thematic_analysis", "interview", "narrative", "mixed"]:
        mutate(
            f"format-{format_name}",
            ["editorial_profile"],
            {"format": format_name, "reason": " reason ", "extra": "ignored"},
        )
    for index, value in enumerate([None, -1, True, "0", 0, 1.25]):
        source = deepcopy(segments)
        source[0]["start_seconds"] = value
        add(f"source-time-{index}", sample(), source=source)
    mutate("max-chapters", ["chapters"], sample()["chapters"] * 24)
    mutate("max-topics", c + ["topics"], sample()["chapters"][0]["topics"] * 24)
    return {
        "format_version": 1,
        "source_sha256": {
            path: hashlib.sha256((ROOT / path).read_bytes()).hexdigest() for path in SOURCES
        },
        "production_plan_constraints": list(get_prompt("episode.knowledge.spine.plan").constraints),
        "cases": cases,
    }


def assembly_cases():
    cases = []
    segments = [{"start_seconds": 1.5, "text": "Source sentence 原文。"}] * 6
    transcript = "Source sentence 原文。\nNumbers remain 1.5, not 15. e\u0301"
    chapter = {
        "chapter_index": 0,
        "name": "invented heading",
        "timestamp": 999,
        "children": [
            {
                "topic_index": 0,
                "name": "invented topic",
                "children": [
                    {
                        "name": " Authored fact ",
                        "source_quote": " Source sentence 原文。 ",
                        "unknown": "ignored",
                    }
                ],
            }
        ],
    }
    base = {
        "summary": " Summary \u3000",
        "takeaways": ["Takeaway"],
        "outline": "ignore me",
        "mindmap": {"name": "invented episode", "children": [chapter]},
        "keywords": [{"term": "Term", "source_indices": [0]}],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }

    def add(name, raw, *, plan=None, source=None, text=None):
        plan = deepcopy(sample() if plan is None else plan)
        source = deepcopy(segments if source is None else source)
        text = transcript if text is None else text
        before = deepcopy(raw)
        try:
            output = assemble_spine_output(
                raw, plan, episode_title="Real Episode 标题", segments=source, transcript=text
            )
            error = None
        except ValueError as exc:
            output, error = None, str(exc)
        assert before == raw
        cases.append(
            {
                "name": name,
                "raw": deepcopy(raw),
                "plan": plan,
                "segments": source,
                "transcript": text,
                "episode_title": "Real Episode 标题",
                "output": output,
                "error": error,
            }
        )

    def change(name, path, value=None, *, remove=False, **options):
        raw = deepcopy(base)
        node = raw
        for key in path[:-1]:
            node = node[key]
        if remove:
            del node[path[-1]]
        else:
            node[path[-1]] = value
        add(name, raw, **options)

    c = ["mindmap", "children", 0]
    t = c + ["children", 0]
    f = t + ["children", 0]
    add("locked-identities", base)
    add("nonobject-renderer", [])
    for field in ["summary", "takeaways", "mindmap", "keywords", "highlights", "qa", "coverage"]:
        change(f"missing-{field}", [field], remove=True)
    change("optional-outline", ["outline"], remove=True)
    for field in ["summary", "takeaways", "keywords", "highlights", "qa", "coverage"]:
        change(f"invalid-{field}", [field], None)
    for name, path, value in [
        ("null-mindmap", ["mindmap"], None),
        ("wrong-chapter-count", ["mindmap", "children"], []),
        ("nonobject-rendered-chapter", c, "chapter"),
        ("bad-chapter-index", c + ["chapter_index"], 2),
        ("string-chapter-index", c + ["chapter_index"], "0"),
        ("equal-float-rendered-index", c + ["chapter_index"], 0.0),
        ("equal-bool-rendered-index", c + ["chapter_index"], False),
        ("wrong-topic-count", c + ["children"], []),
        ("nonobject-rendered-topic", t, "topic"),
        ("wrong-topic-index", t + ["topic_index"], 2),
        ("null-facts", t + ["children"], None),
        ("empty-facts", t + ["children"], []),
        ("scalar-fact", f, "fact"),
        ("empty-fact", f + ["name"], " "),
        ("long-fact", f + ["name"], "f" * 1201),
        ("quote-null", f + ["source_quote"], None),
        ("quote-empty", f + ["source_quote"], " "),
        ("quote-long", f + ["source_quote"], "q" * 1601),
        ("quote-spacing", f + ["source_quote"], "S o u r c e sentence 原 文。"),
        ("quote-number-change", f + ["source_quote"], "Numbers remain 15"),
        ("quote-metric-change", f + ["source_quote"], "Profits remain 1.5"),
        ("quote-unicode-not-normalized", f + ["source_quote"], "é"),
        ("quote-decomposed-exact", f + ["source_quote"], "e\u0301"),
    ]:
        change(name, path, value)
    grouped = sample()
    grouped["chapters"] *= 3
    grouped["chapters"] = deepcopy(grouped["chapters"])
    for index in range(3):
        grouped["chapters"][index] = deepcopy(grouped["chapters"][index])
        grouped["chapters"][index]["group"] = ["é", "é", "e\u0301"][index]
    raw = deepcopy(base)
    raw["mindmap"]["children"] = []
    for index in range(3):
        value = deepcopy(chapter)
        value["chapter_index"] = index
        raw["mindmap"]["children"].append(value)
    add("grouped-exact-identity", raw, plan=grouped)
    return cases


def fixture_bytes():
    fixture = build_fixture()
    fixture["assembly_cases"] = assembly_cases()
    return (
        json.dumps(fixture, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + chr(10)
    ).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    payload = fixture_bytes()
    if args.check:
        if not TARGET.exists() or TARGET.read_bytes() != payload:
            raise SystemExit("Spine fixture drift; regenerate and review Python/Swift parity")
    else:
        TARGET.parent.mkdir(parents=True, exist_ok=True)
        TARGET.write_bytes(payload)
    print(f"Spine fixtures verified: {len(build_fixture()['cases'])} cases")


if __name__ == "__main__":
    main()
