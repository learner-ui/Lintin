"""Freeze production character packing and plan-stage requirements; never token estimates."""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import random
from copy import deepcopy
from itertools import product
from pathlib import Path
from types import SimpleNamespace

from podcast_news_lab.episodes import knowledge_spine_service as service
from podcast_news_lab.knowledge_pipeline import (
    aggregate_knowledge_map_outputs,
    build_knowledge_map_chunks,
)
from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[1]
RESOURCES = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources"
TARGET = RESOURCES / "KnowledgeChunkParity.json"
BASE = RESOURCES / "SpinePlanParity.json"
OWNER = ROOT / "src/podcast_news_lab/episodes/knowledge_spine_service.py"
SOURCES = [
    "src/podcast_news_lab/knowledge_pipeline.py",
    "src/podcast_news_lab/episodes/knowledge_spine.py",
    "src/podcast_news_lab/episodes/knowledge_spine_service.py",
    "src/podcast_news_lab/prompts/knowledge_reading.py",
    "src/podcast_news_lab/prompts/registry.py",
]


def chunks(args):
    return build_knowledge_map_chunks(args["sections"], args["outline"], max_chars=args["maximum"])


def evaluate(operation, args):
    if operation == "chunks":
        values = chunks(args)
        return [
            dict(
                index=c.index,
                sections=list(c.sections),
                text=c.text,
                char_count=c.char_count,
                payload=c.as_payload(count=len(values)),
            )
            for c in values
        ]
    if operation == "aggregate":
        return aggregate_knowledge_map_outputs(chunks(args), args["outputs"])
    if operation != "plan":
        raise AssertionError("Unknown test operation")
    # Execute the existing real closure; requirements are not copied into an oracle.
    tree = ast.parse(OWNER.read_text())
    owner = next(
        n
        for n in tree.body
        if isinstance(n, ast.ClassDef) and n.name == "EditorialSpineKnowledgeGeneration"
    )
    validators = [
        n for n in ast.walk(owner) if isinstance(n, ast.FunctionDef) and n.name == "validate_plan"
    ]
    assert len(validators) == 1, "Production plan validator ownership changed"
    code = compile(ast.Module(body=validators, type_ignores=[]), str(OWNER), "exec")
    namespace = dict(service.__dict__)
    namespace.update(
        segments=args["segments"],
        plan_definition=SimpleNamespace(
            constraints=args.get(
                "constraints", get_prompt("episode.knowledge.spine.plan").constraints
            )
        ),
    )
    exec(code, namespace)
    return namespace["validate_plan"](deepcopy(args["plan"]))


def base():
    return dict(
        sections=[
            dict(title="开场 é", paragraphs=["第一段，完整保留。" * 70, "  ", "第二段。" * 20]),
            dict(title="Source", paragraphs=["The original limitations remain. " * 20]),
        ],
        outline=[dict(title="Source", start_seconds=12.5)],
        maximum=700,
    )


def build_cases():
    cases = []

    def add(operation, name, args):
        before = deepcopy(args)
        output, error = None, None
        try:
            output = evaluate(operation, args)
        except ValueError as exc:
            error = str(exc)
        assert args == before
        cases.append(
            dict(operation=operation, name=name, arguments=args, output=output, error=error)
        )

    def chunk(name, change=lambda a: None):
        args = base()
        change(args)
        add("chunks", name, args)

    chunk("chunks-base")
    for limit in [0, 255, 256, 257, 500, 700, 48000]:
        chunk(f"chunks-limit-{limit}", lambda a, v=limit: a.update(maximum=v))
    for i, paragraphs in enumerate(
        [
            [],
            ["", " \t\u001c\u2003"],
            ["  keep whitespace  "],
            ["x" * 127],
            ["x" * 128],
            ["x" * 129],
            ["é👩🏽‍💻" * 100],
            ["中" * 500],
            ['"\\\n\t\r\b\f\u0000\u001f/\u007f\u2028' * 30],
            ["一", "", "二", "  ", "三"],
            ["\u200b"],
            ["x" * 20001],
        ]
    ):
        chunk(
            f"chunks-paragraph-{i}",
            lambda a, p=paragraphs: a.update(sections=[dict(title="", paragraphs=p)], maximum=256),
        )
    for punctuation in ["。", "！", "？", "!", "?", ".", "\n", " "]:
        for offset in [63, 64, 65, 127, 128]:
            chunk(
                f"chunks-boundary-{ord(punctuation)}-{offset}",
                lambda a, p=punctuation, o=offset: a.update(
                    sections=[dict(title="Boundary", paragraphs=["x" * o + p + "y" * 200])],
                    maximum=256,
                ),
            )
    for i, timestamp in enumerate(
        [
            None,
            True,
            False,
            0,
            1,
            1.0,
            -0.0,
            0.00001,
            0.000001,
            0.0000001,
            1e15,
            1e16,
            1.2345678901234567e20,
            9007199254740993,
            -2.5,
        ]
    ):
        chunk(
            f"chunks-time-{i}",
            lambda a, t=timestamp: a.update(outline=[dict(title="Source", start_seconds=t)]),
        )
    chunk(
        "chunks-duplicate-heading",
        lambda a: a.update(
            outline=[dict(title="Source", start_seconds=1), dict(title="Source", start_seconds=2)]
        ),
    )
    chunk(
        "chunks-unicode-heading-identity",
        lambda a: a.update(
            sections=[
                dict(title="é", paragraphs=["combining"]),
                dict(title="é", paragraphs=["precomposed"]),
            ],
            outline=[dict(title="é", start_seconds=3), dict(title="é", start_seconds=4)],
        ),
    )
    chunk(
        "chunks-oversize-metadata",
        lambda a: a.update(sections=[dict(title="长" * 300, paragraphs=["x"])], maximum=256),
    )
    chunk("chunks-empty-sections", lambda a: a.update(sections=[]))
    # Exact packing boundary includes JSON metadata and escaped string codepoints.
    for delta in [-1, 0, 1]:
        args = dict(
            sections=[dict(title="Packing boundary", paragraphs=["a", "b"])],
            outline=[],
            maximum=48000,
        )
        size = chunks(args)[0].char_count
        assert size - 1 >= 256
        args["maximum"] = size + delta
        add("chunks", f"chunks-exact-packing-{delta}", args)
    rng = random.Random(20260927)
    for i in range(24):
        paragraphs = [
            "".join(rng.choices('a中 é😀。\n\t\\"', k=rng.randrange(1, 600))) for _ in range(4)
        ]
        chunk(
            f"chunks-seeded-unicode-{i}",
            lambda a, p=paragraphs: a.update(
                sections=[dict(title="Synthetic", paragraphs=p)], maximum=503
            ),
        )

    def map_output(index):
        return dict(
            summary=f"Map {index}",
            takeaways=[],
            outline=[],
            mindmap={},
            keywords=[],
            highlights=[],
            qa=[],
            coverage=[],
        )

    for name, change in [
        ("ordered", lambda a: None),
        ("short", lambda a: a["outputs"].pop()),
        ("long", lambda a: a["outputs"].append(map_output(999))),
        ("missing-field", lambda a: a["outputs"][-1].pop("coverage")),
        ("wrong-type", lambda a: a["outputs"][0].update(mindmap=[])),
    ]:
        args = base()
        args["outputs"] = [map_output(c.index) for c in chunks(args)]
        change(args)
        add("aggregate", "aggregate-" + name, args)
    add("aggregate", "aggregate-empty", dict(sections=[], outline=[], maximum=256, outputs=[]))

    vectors = json.loads(BASE.read_bytes())["cases"]
    for name in ["editorial-preview", "format-interview", "legacy-summary"]:
        source = next(c for c in vectors if c["name"] == name)
        for flags in product([False, True], repeat=2):
            args = dict(
                plan=deepcopy(source["plan"]),
                segments=deepcopy(source["segments"]),
                constraints=[
                    f
                    for f, yes in zip(
                        ["transcript_editorial_profile", "chapter_preview_not_sentence_count"],
                        flags,
                        strict=True,
                    )
                    if yes
                ],
            )
            add("plan", f"plan-{name}-{int(flags[0])}{int(flags[1])}", args)
        add(
            "plan",
            "plan-default-" + name,
            dict(plan=deepcopy(source["plan"]), segments=deepcopy(source["segments"])),
        )
    return cases


def fixture_bytes():
    prompt = get_prompt("episode.knowledge.spine.plan")
    value = dict(
        version="production-character-chunks-v1",
        cases=build_cases(),
        default_plan_constraints=list(prompt.constraints),
        default_plan_version=prompt.version,
        source_sha256={
            p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest()
            for p in [*SOURCES, str(BASE.relative_to(ROOT))]
        },
    )
    return (
        json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True, allow_nan=False) + chr(10)
    ).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    content = fixture_bytes()
    if args.check:
        if not TARGET.exists() or TARGET.read_bytes() != content:
            raise SystemExit("Knowledge chunk fixture drift; review production and Native parity")
    else:
        TARGET.write_bytes(content)
    print(f"Knowledge chunk fixtures verified: {len(json.loads(content)['cases'])} cases")


if __name__ == "__main__":
    main()
