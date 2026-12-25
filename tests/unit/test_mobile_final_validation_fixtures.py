from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_final_validation_fixtures", ROOT / "scripts/export_mobile_final_validation_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_fixture_reproducibility_owners_and_production_default():
    assert exporter.fixture_bytes() == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    assert len(FROZEN["cases"]) == len({c["name"] for c in FROZEN["cases"]}) == 183
    assert {c["operation"] for c in FROZEN["cases"]} == {"map", "reduce", "final"}
    prompt = get_prompt("episode.knowledge.spine.render")
    assert FROZEN["default_constraints"] == list(prompt.constraints)
    assert FROZEN["default_version"] == prompt.version
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest


@pytest.mark.parametrize("case", FROZEN["cases"], ids=lambda c: c["name"])
def test_actual_production_closure_and_input_immutability(case):
    args = deepcopy(case["arguments"])
    if case["error"] is None:
        assert exporter.evaluate(case["operation"], args) == case["output"]
    else:
        with pytest.raises(ValueError) as error:
            exporter.evaluate(case["operation"], args)
        assert str(error.value) == case["error"]
    assert args == case["arguments"]
    assert exporter.native_error(case["error"]) == case["native_error"]


def test_gate_distinguishes_shape_from_source_validation_and_keeps_anchors():
    cases = {c["name"]: c for c in FROZEN["cases"]}
    assert cases["map-empty-valid"]["error"] is None
    assert cases["final-default"]["error"] is None
    for name in [
        "final-fact-outside-topic",
        "final-server-evidence",
        "final-wrong-quote",
        "final-no-display-support",
    ]:
        assert cases[name]["error"] is not None
    large = cases["final-exact-large-time-anchors"]["output"]
    assert large["outline"][0]["start_seconds"] == 9007199254740993
    assert large["outline"][1]["start_seconds"] == 9007199254740995
    default = cases["final-default"]["output"]
    assert default["outline"][0]["preview"] == "Edited chapter zero."
    assert default["mindmap"]["children"][0]["name"] == "Chapter 0"
    assert default["highlights"][0]["source_segment_ids"] == ["s0", "s1"]
    assert cases["final-bool-preview-indices"]["error"] is None
    assert cases["final-float-preview-indices"]["error"] is None
    assert cases["final-preview-1"]["error"] == "Source editor changed chapter preview identity"
    faithful = cases["final-faithful"]["output"]["highlights"][0]
    assert faithful["source_evidence"]["display_rendition"]["context_units"][0][
        "source_segment_ids"
    ] == ["s3"]
