from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

from podcast_news_lab.episodes.knowledge_spine import (
    assemble_spine_output,
    build_spine_outline,
    validate_spine_plan,
)
from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_spine_fixtures", ROOT / "scripts/export_mobile_spine_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_export_pins_production_owner_and_exact_frozen_assets():
    payload = exporter.fixture_bytes()
    assert payload == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest
    assert FROZEN["production_plan_constraints"] == list(
        get_prompt("episode.knowledge.spine.plan").constraints
    )
    assert len(FROZEN["cases"]) == 101
    assert len(FROZEN["assembly_cases"]) == 40
    for key in ["cases", "assembly_cases"]:
        assert len({item["name"] for item in FROZEN[key]}) == len(FROZEN[key])


@pytest.mark.parametrize("case", FROZEN["cases"], ids=lambda value: value["name"])
def test_frozen_plan_and_outline_match_actual_python(case):
    before = deepcopy(case)
    if case["error"] is not None:
        with pytest.raises(ValueError) as error:
            validate_spine_plan(case["plan"], case["segments"])
        assert str(error.value) == case["error"]
    else:
        plan = validate_spine_plan(case["plan"], case["segments"])
        assert plan == case["normalized"]
        assert build_spine_outline(plan, case["segments"]) == case["outline"]
    assert case == before


@pytest.mark.parametrize("case", FROZEN["assembly_cases"], ids=lambda value: value["name"])
def test_frozen_assembly_matches_actual_python_and_preserves_inputs(case):
    before = deepcopy(case)

    def assemble():
        return assemble_spine_output(
            case["raw"],
            case["plan"],
            episode_title=case["episode_title"],
            segments=case["segments"],
            transcript=case["transcript"],
        )

    if case["error"] is not None:
        with pytest.raises(ValueError) as error:
            assemble()
        assert str(error.value) == case["error"]
    else:
        assert assemble() == case["output"]
    assert case == before


def test_production_plan_and_renderer_index_semantics_remain_distinct():
    plans = {item["name"]: item for item in FROZEN["cases"]}
    assembly = {item["name"]: item for item in FROZEN["assembly_cases"]}
    # Plan reference indices require actual ints; renderer order labels use == in production.
    assert plans["chapter-start-bad-0"]["error"]
    assert plans["chapter-start-bad-2"]["error"]
    assert assembly["equal-float-rendered-index"]["error"] is None
    assert assembly["equal-bool-rendered-index"]["error"] is None
    assert assembly["quote-unicode-not-normalized"]["error"]
    assert assembly["quote-number-change"]["error"]
    result = assembly["locked-identities"]["output"]
    assert result["mindmap"]["name"] == "Real Episode 标题"
    assert result["outline"][0]["start_seconds"] == 1.5
    assert result["mindmap"]["children"][0]["timestamp"] == 1.5


def test_fixture_check_rejects_drift_without_writing(tmp_path, monkeypatch):
    target = tmp_path / "SpinePlanParity.json"
    monkeypatch.setattr(exporter, "TARGET", target)
    monkeypatch.setattr("sys.argv", ["export_mobile_spine_fixtures.py", "--check"])
    with pytest.raises(SystemExit, match="drift"):
        exporter.main()
    assert not target.exists()
    target.write_bytes(exporter.fixture_bytes())
    exporter.main()
    target.write_bytes(b"changed")
    with pytest.raises(SystemExit, match="drift"):
        exporter.main()
    assert target.read_bytes() == b"changed"
