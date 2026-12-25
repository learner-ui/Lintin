from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_highlight_fixtures", ROOT / "scripts/export_mobile_highlight_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_fixture_is_deterministic_and_pins_production_dependencies():
    assert exporter.fixture_bytes() == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    assert len(FROZEN["cases"]) == 250
    assert len({case["name"] for case in FROZEN["cases"]}) == 250
    assert {case["operation"] for case in FROZEN["cases"]} == {
        "normalize",
        "lossless",
        "select",
        "between",
        "punctuate",
        "clean",
        "display",
        "render",
        "clean_selected",
        "candidates",
    }
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest


@pytest.mark.parametrize("case", FROZEN["cases"], ids=lambda case: case["name"])
def test_production_outputs_errors_and_immutable_input(case):
    arguments = deepcopy(case["arguments"])
    if case["error"] is not None:
        with pytest.raises(ValueError) as error:
            exporter.evaluate(case["operation"], arguments)
        assert str(error.value) == case["error"]
    else:
        assert exporter.evaluate(case["operation"], arguments) == case["output"]
    assert arguments == case["arguments"]


def test_raw_span_and_editorial_rendition_are_not_replaced_with_rewritten_evidence():
    cases = {case["name"]: case for case in FROZEN["cases"]}
    selected = cases["select-raw-codepoints"]
    span = selected["output"]["display_span"][0]
    assert span["start_character"] == 4
    raw = selected["arguments"]["sources"][0][span["start_character"] : span["end_character"]]
    assert raw == "产品 对 用户 干扰 更少 可以 远离 屏幕 追踪 健康状况"
    faithful = cases["render-faithful-3"]["output"]
    assert faithful["source_quote"] != faithful["text"]
    assert faithful["display_rendition"]["kind"] == "faithful_edit"
    assert "display_cleanup" not in faithful
    assert cases["render-faithful-cannot-invent-source"]["error"] is not None
    assert cases["render-punctuation-alone-ignored"]["output"] == cases["render-plain"]["output"]
