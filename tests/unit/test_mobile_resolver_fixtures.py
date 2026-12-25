from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_resolver_fixtures", ROOT / "scripts/export_mobile_resolver_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_fixture_pins_production_sources_and_is_reproducible():
    assert exporter.fixture_bytes() == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    assert len(FROZEN["cases"]) == 131
    assert len({case["name"] for case in FROZEN["cases"]}) == 131
    assert {case["operation"] for case in FROZEN["cases"]} == {"materialize", "resolve", "pipeline"}
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest


@pytest.mark.parametrize("case", FROZEN["cases"], ids=lambda case: case["name"])
def test_production_result_and_error_preserve_raw_plan_and_source_inputs(case):
    args = deepcopy(case["arguments"])
    if case["error"] is not None:
        with pytest.raises(ValueError) as error:
            exporter.evaluate(case["operation"], args)
        assert str(error.value) == case["error"]
    else:
        assert exporter.evaluate(case["operation"], args) == case["output"]
    # Existing Python mutates only assembled, while the new Native API returns a copied value.
    for key in args.keys() - {"assembled"}:
        assert args[key] == case["arguments"][key]
    assert case["native_error"] == exporter.native_error(case["error"])


def test_support_selection_is_not_display_context_or_renumbered_source():
    cases = {case["name"]: case for case in FROZEN["cases"]}
    result = cases["resolve-faithful-context-6"]["output"]["highlights"][0]
    assert result["source_segment_ids"] == ["s0", "s1"]
    assert result["source_evidence"]["display_unit_index"] == 1
    assert result["start_seconds"] == 9
    assert [
        unit["source_segment_ids"]
        for unit in result["source_evidence"]["display_rendition"]["context_units"]
    ] == [["s2"], ["s0"], ["s2"]]
    assert cases["resolve-cannot-borrow-unselected"]["error"] is not None
    for name in [
        "pipeline-grouped",
        "pipeline-separate-groups",
        "pipeline-cross-unit-highlight",
        "pipeline-explicit-cleanup",
        "pipeline-token-display",
    ]:
        assert cases[name]["error"] is None


def test_window_diagnostic_redaction_keeps_field_and_bounds_not_invalid_payload():
    cases = {case["name"]: case for case in FROZEN["cases"]}
    case = cases["resolve-fact-indices-4"]
    assert "['0']" in case["error"]
    assert case["native_error"] == "fact 0/0/0 source indices lie outside permitted window [0, 1]"
    for case in FROZEN["cases"]:
        if case["error"] != case["native_error"]:
            assert " lie outside permitted window " in case["error"]
