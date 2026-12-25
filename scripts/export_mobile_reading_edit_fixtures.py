"""Freeze current production reading-editor rules using synthetic source packets only."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from copy import deepcopy
from itertools import product
from pathlib import Path

from podcast_news_lab.episodes.knowledge_reading_edit import (
    apply_reading_edits,
    reading_copyedit_batches,
    reading_edit_batches,
    reading_edit_items,
    validate_reading_edits,
)
from podcast_news_lab.episodes.knowledge_spine import assemble_spine_output
from podcast_news_lab.episodes.knowledge_spine_evidence import (
    materialize_reading_output,
    resolve_spine_evidence,
)

ROOT = Path(__file__).resolve().parents[1]
RESOURCES = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources"
TARGET = RESOURCES / "ReadingEditParity.json"
BASE = RESOURCES / "SpineEvidenceParity.json"
SOURCES = [
    "src/podcast_news_lab/episodes/knowledge_reading_edit.py",
    "src/podcast_news_lab/episodes/knowledge_highlights.py",
    "src/podcast_news_lab/transcript_cleanup_rules.py",
    "src/podcast_news_lab/episodes/knowledge_spine.py",
    "src/podcast_news_lab/episodes/knowledge_spine_evidence.py",
]


def base():
    # Reuse synthetic inputs, never reuse frozen expected output as an oracle.
    cases = json.loads(BASE.read_bytes())["cases"]
    return deepcopy(next(c["arguments"] for c in cases if c["name"] == "pipeline-ordinary"))


def packets(args):
    return reading_edit_items(
        args["draft"], args["plan"], args["segments"], **args.get("options", {})
    )


def edits_for(items):
    return [
        dict(id=i["id"], content=deepcopy(i["draft"]), source_indices=i["source_indices"])
        for i in items
    ]


def native_error(message):
    if message is None:
        return None
    message = re.sub(r"; returned .*?, allowed (\[.*\])$", r"; allowed \1", message)
    return re.sub(
        r"; selected (q\d+) is .*?; keep every source word, including repetitions$",
        r"; selected \1; keep every source word, including repetitions",
        message,
        flags=re.DOTALL,
    )


def evaluate(operation, args):
    if operation == "packets":
        return packets(args)
    if operation == "batches":
        function = reading_copyedit_batches if args.get("separate") else reading_edit_batches
        return function(args["items"])
    if operation == "validate":
        return validate_reading_edits(
            args["output"],
            args["items"],
            faithful_highlight_display=args.get("faithful", False),
        )
    if operation == "apply":
        draft, plan = apply_reading_edits(args["draft"], args["plan"], args["edits"])
        return dict(draft=draft, plan=plan)
    if operation == "pipeline":
        items = packets(args)
        checked = validate_reading_edits(
            args["output"], items, faithful_highlight_display=args.get("faithful", False)
        )
        # Cached successful editor outputs must be revalidated under the same contract.
        assert (
            validate_reading_edits(
                checked, items, faithful_highlight_display=args.get("faithful", False)
            )
            == checked
        )
        draft, plan = apply_reading_edits(args["draft"], args["plan"], checked["edits"])
        raw = materialize_reading_output(draft, args["segments"])
        output = assemble_spine_output(
            raw,
            plan,
            episode_title="Synthetic episode",
            segments=args["segments"],
            transcript=" ".join(s["text"] for s in args["segments"]),
        )
        resolved = resolve_spine_evidence(output, raw, plan, args["segments"])
        return dict(checked=checked, draft=draft, plan=plan, resolved=resolved)
    raise AssertionError(operation)


def build_cases():
    cases = []

    def add(operation, name, args):
        args = deepcopy(args)
        try:
            output, error = evaluate(operation, deepcopy(args)), None
        except ValueError as exc:
            output, error = None, str(exc)
        cases.append(
            dict(
                name=f"{operation}-{name}",
                operation=operation,
                arguments=args,
                output=output,
                error=error,
                native_error=native_error(error),
            )
        )

    for i, flags in enumerate(product([False, True], repeat=3)):
        args = base()
        args["options"] = dict(
            zip(
                ["quote_candidates", "extended_highlight_context", "sentence_quote_options"],
                flags,
                strict=True,
            )
        )
        add("packets", f"options-{i}", args)
    for index, text in enumerate(
        [
            "只 在 部 分 城 市 ， 尚 未 完 成。",
            "  alpha  beta\n😀 e\u0301  ",
            "한 국 어 문 장。",
        ]
    ):
        args = base()
        args["segments"][0]["text"] = text
        add("packets", f"layout-{index}", args)
    for selected in [[], [99], [True], [None], [0, True, 0], [3, 0]]:
        args = base()
        args["draft"]["takeaways"][0]["source_indices"] = selected
        add("packets", f"selection-{len(cases)}", args)
    args = base()
    args["draft"]["highlights"][0].pop("quote")
    args["options"] = dict(quote_candidates=True)
    add("packets", "without-draft-quote", args)
    # Actual radius differences, rather than a short entire-topic packet masking them.
    args = base()
    args["segments"] = [
        dict(id=f"s{i}", text=f"Original sentence number {i} retains context.", start_seconds=i)
        for i in range(40)
    ]
    for i, chapter in enumerate(args["plan"]["chapters"]):
        chapter["start_source_index"], chapter["end_source_index"] = i * 20, i * 20 + 19
        topic = chapter["topics"][0]
        topic["start_source_index"], topic["end_source_index"] = i * 20 + 10, i * 20 + 14
    args["draft"]["highlights"][0] = dict(
        quote=args["segments"][12]["text"], reason="Original context.", source_indices=[12]
    )
    for flag in [False, True]:
        args["options"] = dict(extended_highlight_context=flag)
        add("packets", f"radius-{flag}", args)

    ordinary = packets(base())
    valid = dict(items=ordinary, output=dict(edits=edits_for(ordinary), audit="retained"))
    add("validate", "ordinary", valid)
    for index, item in enumerate(ordinary):
        for mutation in ["identity", "empty", "fields"]:
            args = deepcopy(valid)
            edit = args["output"]["edits"][index]
            if mutation == "identity":
                edit["id"] = "other/0"
            elif mutation == "empty":
                edit["content"][next(iter(item["draft"]))] = " \u001c "
            else:
                edit["content"]["invented"] = "field"
            add("validate", f"{index}-{mutation}", args)
    for index, value in enumerate([None, {}, "bad", [], [None], [True]]):
        args = deepcopy(valid)
        args["output"]["edits"] = value
        add("validate", f"edits-{index}", args)
    for target in [0, len(ordinary) - 1]:
        for index, selected in enumerate(
            [
                None,
                [],
                [True],
                [0.0],
                ["0"],
                [None],
                [-1],
                [999],
                [0, 0],
                [1, 0],
                [0, 2],
            ]
        ):
            args = deepcopy(valid)
            args["output"]["edits"][target]["source_indices"] = selected
            add("validate", f"indices-{target}-{index}", args)
    for i, content in enumerate([None, [], "bad", {}, dict(title=23, preview="valid")]):
        args = deepcopy(valid)
        args["output"]["edits"][0]["content"] = content
        add("validate", f"content-{i}", args)
    args = deepcopy(valid)
    args["items"][0]["id"] = "chapter/é"
    args["output"]["edits"][0]["id"] = "chapter/e\u0301"
    add("validate", "unicode-identity", args)

    quote = "We, you know, need to, to keep the difficult conditions, not remove them."
    highlight = dict(
        id="highlights/0",
        kind="highlights",
        draft=dict(quote=quote, reason="Original reason."),
        source=[
            dict(source_index=3, text=quote),
            dict(source_index=9, text="Surrounding context remains independently traceable."),
        ],
        source_indices=[3],
        quote_candidates=[dict(quote_id="q0", text=quote, source_indices=[3])],
    )

    def highlight_case(name, content, faithful=False, selected=None):
        add(
            "validate",
            name,
            dict(
                items=[highlight],
                faithful=faithful,
                output=dict(
                    edits=[
                        dict(
                            id="highlights/0",
                            content=content,
                            source_indices=[3] if selected is None else selected,
                        )
                    ]
                ),
            ),
        )

    highlight_case("quote", dict(quote=quote, reason="Original reason."))
    highlight_case("invented-quote", dict(quote="Entirely invented statement.", reason="Reason"))
    cleaned = "We need to keep the difficult conditions, not remove them."
    highlight_case("token-display", dict(quote=quote, display_quote=cleaned, reason="Reason"))
    highlight_case(
        "bad-display", dict(quote=quote, display_quote="Conditions are gone.", reason="Reason")
    )
    highlight_case("faithful-required", dict(quote=quote, reason="Reason"), True)
    for mode, text in [
        ("faithful", cleaned),
        ("faithful-override", "Readable editorial rendition."),
    ]:
        highlight_case(
            mode,
            dict(
                quote=quote,
                display_quote=text,
                reason="Reason",
                display_mode="forged",
                display_context_indices=[999],
            ),
            True,
        )
    for index, display in enumerate([None, "", 1]):
        highlight_case(
            f"faithful-display-{index}",
            dict(quote=quote, display_quote=display, reason="Reason"),
            True,
        )
    for i, content in enumerate(
        [
            dict(
                quote_start="We, you know,",
                quote_end="not remove them",
                punctuation_edits=[],
                reason="Reason",
            ),
            dict(
                quote_start="We, you know,",
                quote_end="not remove them",
                display_quote=cleaned,
                reason="Reason",
            ),
            dict(
                quote_start="Missing boundary",
                quote_end="not remove them",
                punctuation_edits=[],
                reason="Reason",
            ),
            dict(quote_start="We", reason="Reason"),
            dict(
                quote_start="We",
                quote_end="not remove them",
                punctuation_edits=[],
                reason="Reason",
                extra="bad",
            ),
            dict(
                quote_start="We",
                quote_end="not remove them",
                punctuation_edits=[],
                cleanup_edits=[],
                reason="Reason",
            ),
        ]
    ):
        highlight_case(f"boundaries-{i}", content)
    for i, content in enumerate(
        [
            dict(quote_id="q0", reason="Reason"),
            dict(quote_id="invented", reason="Reason"),
            dict(quote_id="q0", quote=quote, reason="Reason"),
            dict(quote_id="q0", display_quote=cleaned, reason="Reason"),
            dict(quote_id="q0", punctuation_edits=[], reason="Reason"),
            dict(
                quote_id="q0",
                quote="We, you know, need to, to keep the difficult conditions.",
                reason="Reason",
            ),
            dict(
                quote_id="q0",
                quote="We need to keep the difficult conditions, not remove them.",
                reason="Reason",
            ),
            dict(quote_id="q0", reason="Reason", extra="forbidden"),
        ]
    ):
        highlight_case(f"candidate-{i}", content)
    highlight_case(
        "candidate-faithful", dict(quote_id="q0", display_quote=cleaned, reason="Reason"), True
    )
    highlight_case("sparse-selection", dict(quote=quote, reason="Reason"), selected=[3, 9])

    for count in [0, 1, 5, 6, 11]:
        for separate in [False, True]:
            items = [
                dict(
                    id=str(i),
                    kind="highlights" if i % 2 == 0 else "qa",
                    source=[dict(text="Source")],
                )
                for i in range(count)
            ]
            add("batches", f"count-{count}-{separate}", dict(items=items, separate=separate))
    for i, sizes in enumerate([[12000, 12000], [12000, 12001], [24001, 1], [1, 24001, 1]]):
        items = [
            dict(id=str(j), kind="qa", source=[dict(text="😀" * size)])
            for j, size in enumerate(sizes)
        ]
        add("batches", f"scalar-size-{i}", dict(items=items))

    args = base()
    args["edits"] = edits_for(packets(args))
    add("apply", "ordinary", args)
    args["edits"][0]["content"] = dict(title="Edited shared chapter", preview="Edited preview.")
    args["edits"][1]["content"]["title"] = "Edited shared topic"
    args["edits"][2]["content"]["name"] = "Edited fact"
    add("apply", "shared-identities", args)
    args["edits"].append(deepcopy(args["edits"][0]))
    args["edits"][-1]["content"]["title"] = "Last validated edit wins"
    add("apply", "sequential", args)
    args["edits"] = []
    add("apply", "empty-preserves-and-projects-previews", args)

    for name in ["ordinary", "shared-title", "faithful", "corrected-takeaway"]:
        args = base()
        args["output"] = dict(edits=edits_for(packets(args)))
        if name == "shared-title":
            args["output"]["edits"][0]["content"]["title"] = "New shared chapter"
        if name == "faithful":
            args["faithful"] = True
            args["output"]["edits"][-1]["content"]["display_quote"] = (
                "只有部分城市的门店开始调整，尚未完成所有审批。"
            )
        if name == "corrected-takeaway":
            edit = next(e for e in args["output"]["edits"] if e["id"] == "takeaways/0")
            edit["content"]["text"] = "Source restrictions remain."
            edit["source_indices"] = [1]
        add("pipeline", name, args)
    return cases


def build_fixture():
    return dict(
        version="production-reading-edit-v1",
        cases=build_cases(),
        source_sha256={
            p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest()
            for p in [*SOURCES, str(BASE.relative_to(ROOT))]
        },
    )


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
            raise SystemExit("Reading editor fixture drift; review production and Native parity")
    else:
        TARGET.write_bytes(content)
    print(f"Reading editor fixtures verified: {len(json.loads(content)['cases'])} cases")


if __name__ == "__main__":
    main()
