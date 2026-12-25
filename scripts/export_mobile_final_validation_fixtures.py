"""Freeze the actual production final-validation closure, without invoking providers."""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import re
from copy import deepcopy
from itertools import product
from pathlib import Path
from types import SimpleNamespace

from podcast_news_lab.episodes import knowledge_spine_service as service
from podcast_news_lab.episodes.knowledge_spine import validate_spine_plan
from podcast_news_lab.knowledge_pipeline import (
    KNOWLEDGE_OUTPUT_FIELDS,
    validate_knowledge_map_output,
    validate_knowledge_reduce_output,
)
from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[1]
RESOURCES = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources"
TARGET = RESOURCES / "FinalValidationParity.json"
BASE = RESOURCES / "SpineEvidenceParity.json"
OWNER = ROOT / "src/podcast_news_lab/episodes/knowledge_spine_service.py"
SOURCES = [
    "src/podcast_news_lab/knowledge_pipeline.py",
    "src/podcast_news_lab/episodes/knowledge_spine_service.py",
    "src/podcast_news_lab/episodes/knowledge_spine.py",
    "src/podcast_news_lab/episodes/knowledge_spine_evidence.py",
    "src/podcast_news_lab/episodes/knowledge_chapters.py",
    "src/podcast_news_lab/episodes/knowledge_highlights.py",
    "src/podcast_news_lab/episodes/knowledge_evidence_excerpt.py",
    "src/podcast_news_lab/transcript_cleanup_rules.py",
    "src/podcast_news_lab/prompts/registry.py",
    "src/podcast_news_lab/prompts/knowledge_reading.py",
]


def production_closure():
    # Execute the actual local function, not a hand-copied oracle. Refuse ambiguous
    # ownership after a refactor. The surrounding service/provider never executes.
    tree = ast.parse(OWNER.read_text())
    owner = next(
        n
        for n in tree.body
        if isinstance(n, ast.ClassDef) and n.name == "EditorialSpineKnowledgeGeneration"
    )
    candidates = [
        n
        for n in ast.walk(owner)
        if isinstance(n, ast.FunctionDef)
        and n.name == "validate"
        and any(
            isinstance(c, ast.Call)
            and isinstance(c.func, ast.Name)
            and c.func.id == "materialize_reading_output"
            for c in ast.walk(n)
        )
    ]
    if len(candidates) != 1:
        raise AssertionError("Production final-validation closure ownership changed")
    return compile(ast.Module(body=[candidates[0]], type_ignores=[]), str(OWNER), "exec")


def base():
    vectors = json.loads(BASE.read_bytes())["cases"]
    args = deepcopy(next(c["arguments"] for c in vectors if c["name"] == "pipeline-ordinary"))
    args["draft"]["chapter_previews"] = ["Edited chapter zero.", "Edited chapter one."]
    args["episode_title"] = "Synthetic episode é 👩🏽‍💻"
    args["transcript"] = " ".join(s["text"] for s in args["segments"])
    return args


def evaluate(operation, args):
    if operation in {"map", "reduce"}:
        function = (
            validate_knowledge_map_output
            if operation == "map"
            else validate_knowledge_reduce_output
        )
        return function(args["output"])
    if operation != "final":
        raise AssertionError("Unknown test operation")
    constraints = args.get("constraints", get_prompt("episode.knowledge.spine.render").constraints)
    namespace = dict(service.__dict__)
    namespace.update(
        locked_plan=validate_spine_plan(deepcopy(args["plan"]), args["segments"]),
        segments=deepcopy(args["segments"]),
        episode={"title": args["episode_title"]},
        transcript=args["transcript"],
        render_definition=SimpleNamespace(constraints=constraints),
        complete_support="complete_support_preserved" in constraints,
    )
    exec(production_closure(), namespace)
    return namespace["validate"](deepcopy(args["draft"]))


def native_error(error):
    match = re.fullmatch(
        r"(.+) source indices .* lie outside permitted window (\[-?\d+, -?\d+\])", error or ""
    )
    return f"{match[1]} source indices lie outside permitted window {match[2]}" if match else error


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
            dict(
                operation=operation,
                name=name,
                arguments=args,
                output=output,
                error=error,
                native_error=native_error(error),
            )
        )

    shape = {
        f: {} if f == "mindmap" else "" if f == "summary" else [] for f in KNOWLEDGE_OUTPUT_FIELDS
    }
    for operation in ["map", "reduce"]:
        add(operation, operation + "-empty-valid", dict(output=deepcopy(shape)))
        extra = {**deepcopy(shape), "future": {"original": "é 来源", "null": None}}
        add(operation, operation + "-extras", dict(output=extra))
        for index, value in enumerate([None, False, 2, "text", [], {}]):
            add(operation, f"{operation}-root-{index}", dict(output=value))
        for field in KNOWLEDGE_OUTPUT_FIELDS:
            missing = deepcopy(shape)
            del missing[field]
            add(operation, f"{operation}-missing-{field}", dict(output=missing))
            for index, value in enumerate([None, False, 2, "text", [], {}]):
                add(
                    operation,
                    f"{operation}-field-{field}-{index}",
                    dict(output={**deepcopy(shape), field: value}),
                )

    def final(name, change=lambda a: None):
        args = base()
        change(args)
        add("final", name, args)

    final("final-default")
    final(
        "final-object-previews",
        lambda a: a["draft"].update(
            chapter_previews=[
                {"chapter_index": 0, "preview": "New zero."},
                {"chapter_index": 1, "preview": "New one."},
            ]
        ),
    )
    final(
        "final-bool-preview-indices",
        lambda a: a["draft"].update(
            chapter_previews=[
                {"chapter_index": False, "preview": "New zero."},
                {"chapter_index": True, "preview": "New one."},
            ]
        ),
    )
    final(
        "final-float-preview-indices",
        lambda a: a["draft"].update(
            chapter_previews=[
                {"chapter_index": 0.0, "preview": "New zero."},
                {"chapter_index": 1.0, "preview": "New one."},
            ]
        ),
    )
    for index, value in enumerate(
        [
            None,
            [],
            {},
            "preview",
            ["Only one"],
            ["x", "y", "z"],
            ["x", None],
            ["", "y"],
            ["\u001c\u2003", "y"],
            [{"chapter_index": 1, "preview": "x"}, {"chapter_index": 0, "preview": "y"}],
            [{"chapter_index": "0", "preview": "x"}, {"chapter_index": 1, "preview": "y"}],
            [{"chapter_index": 0}, {"chapter_index": 1, "preview": "y"}],
            [{"chapter_index": 0, "preview": "x"}, "y"],
            ["  é 👩🏽‍💻  ", "\u200b"],
        ]
    ):
        final(f"final-preview-{index}", lambda a, v=value: a["draft"].update(chapter_previews=v))
    final("final-preview-missing", lambda a: a["draft"].pop("chapter_previews"))
    for field in KNOWLEDGE_OUTPUT_FIELDS:
        final("final-missing-" + field, lambda a, f=field: a["draft"].pop(f, None))
    for index, value in enumerate([[], [False], [0.0], [0, 0], [99], None]):
        final(
            f"final-summary-sources-{index}",
            lambda a, v=value: a["draft"].update(summary_source_indices=v),
        )
    final(
        "final-fact-outside-topic",
        lambda a: a["draft"]["mindmap"]["children"][0]["children"][0]["children"][0].update(
            source_indices=[2]
        ),
    )
    final("final-server-evidence", lambda a: a["draft"]["qa"][0].update(source_evidence={}))
    final(
        "final-wrong-quote",
        lambda a: a["draft"]["highlights"][0].update(quote="not original source"),
    )
    final(
        "final-faithful",
        lambda a: a["draft"]["highlights"][0].update(
            display_mode="faithful_edit",
            display_quote="只有部分城市的门店开始调整，尚未完成所有审批。",
            display_context_indices=[3, 0, 1],
        ),
    )
    final("final-groups", lambda a: [c.update(group="Part é") for c in a["plan"]["chapters"]])
    final(
        "final-title-locked",
        lambda a: a["draft"]["mindmap"]["children"][0].update(name="Ignored model heading"),
    )
    final("final-no-display-support", lambda a: [s.update(text="tiny") for s in a["segments"][2:]])
    for index, value in enumerate([None, True, "1.5", -1, 100, 9007199254740993]):
        final(f"final-time-{index}", lambda a, v=value: a["segments"][0].update(start_seconds=v))

    def large_times(a):
        for i, row in enumerate(a["segments"]):
            row["start_seconds"] = 9007199254740993 + i

    final("final-exact-large-time-anchors", large_times)
    flags = ["reading_source_units", "source_editor_review", "complete_support_preserved"]
    for mask in product([False, True], repeat=3):

        def change(a, bits=mask):
            a["constraints"] = [f for f, enabled in zip(flags, bits, strict=True) if enabled]
            if not bits[0]:
                a["draft"]["takeaways"] = ["Original takeaway."]
                a["draft"]["highlights"][0]["text"] = a["draft"]["highlights"][0]["quote"]

        final("final-flags-" + "".join(str(int(b)) for b in mask), change)
    return cases


def fixture_bytes():
    prompt = get_prompt("episode.knowledge.spine.render")
    value = dict(
        version="production-final-validation-v1",
        cases=build_cases(),
        default_constraints=list(prompt.constraints),
        default_version=prompt.version,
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
            raise SystemExit("Final validation fixture drift; review production and Native parity")
    else:
        TARGET.write_bytes(content)
    print(f"Final validation fixtures verified: {len(json.loads(content)['cases'])} cases")


if __name__ == "__main__":
    main()
