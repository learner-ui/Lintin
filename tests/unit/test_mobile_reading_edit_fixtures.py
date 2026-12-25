from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_reading_edit_fixtures", ROOT / "scripts/export_mobile_reading_edit_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_production_sources_and_fixture_are_pinned_and_reproducible():
    assert exporter.fixture_bytes() == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    assert len(FROZEN["cases"]) == len({c["name"] for c in FROZEN["cases"]}) == 133
    assert {c["operation"] for c in FROZEN["cases"]} == {
        "packets",
        "batches",
        "validate",
        "apply",
        "pipeline",
    }
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest


@pytest.mark.parametrize("case", FROZEN["cases"], ids=lambda c: c["name"])
def test_production_result_error_and_input_immutability(case):
    args = deepcopy(case["arguments"])
    if case["error"] is None:
        assert exporter.evaluate(case["operation"], args) == case["output"]
    else:
        with pytest.raises(ValueError) as error:
            exporter.evaluate(case["operation"], args)
        assert str(error.value) == case["error"]
    assert args == case["arguments"]
    assert exporter.native_error(case["error"]) == case["native_error"]


def test_source_packets_are_not_truncated_or_mistaken_for_token_budget():
    cases = {c["name"]: c for c in FROZEN["cases"]}
    assert len(cases["batches-scalar-size-0"]["output"]) == 1
    assert len(cases["batches-scalar-size-1"]["output"]) == 2
    oversized = cases["batches-scalar-size-2"]["output"][0][0]
    assert len(oversized["source"][0]["text"]) == 24001
    narrow = cases["packets-radius-False"]["output"][-1]["source"]
    wide = cases["packets-radius-True"]["output"][-1]["source"]
    assert [r["source_index"] for r in narrow] == list(range(10, 15))
    assert [r["source_index"] for r in wide] == list(range(25))


def test_editor_changes_shared_title_and_retains_faithful_source_context():
    cases = {c["name"]: c for c in FROZEN["cases"]}
    edited = cases["pipeline-shared-title"]["output"]
    assert edited["plan"]["chapters"][0]["title"] == "New shared chapter"
    assert edited["resolved"]["mindmap"]["children"][0]["name"] == "New shared chapter"
    faithful = cases["pipeline-faithful"]["output"]
    content = faithful["checked"]["edits"][-1]["content"]
    assert content["display_mode"] == "faithful_edit"
    assert content["display_context_indices"] == [0, 1, 2, 3]
    assert faithful["resolved"]["highlights"][0]["source_segment_ids"] == ["s0", "s1"]
    for c in FROZEN["cases"]:
        if c["error"] != c["native_error"]:
            assert "; returned " in c["error"] or "; selected q0 is " in c["error"]
