from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

from podcast_news_lab.episodes.knowledge_evidence_excerpt import attach_evidence_excerpt
from podcast_news_lab.episodes.knowledge_spine import build_spine_source_catalog
from podcast_news_lab.episodes.knowledge_spine_evidence import reading_draft_with_sources
from podcast_news_lab.prompts.registry import get_prompt

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_evidence_fixtures", ROOT / "scripts/export_mobile_evidence_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_frozen_assets_are_deterministic_and_pin_actual_production_sources():
    assert exporter.fixture_bytes() == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    assert len(FROZEN["excerpt_cases"]) == 73
    assert len(FROZEN["context_cases"]) == 26
    assert len(FROZEN["catalog_cases"]) == 32
    assert FROZEN["production_plan_constraints"] == list(
        get_prompt("episode.knowledge.spine.plan").constraints
    )
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest
    for key in ["excerpt_cases", "context_cases", "catalog_cases"]:
        assert len({case["name"] for case in FROZEN[key]}) == len(FROZEN[key])


@pytest.mark.parametrize("case", FROZEN["excerpt_cases"], ids=lambda value: value["name"])
def test_python_excerpt_result_error_and_source_immutability(case):
    before = deepcopy(case)
    output = deepcopy(case["item"])

    def attach():
        attach_evidence_excerpt(
            output, case["rows"], field=case["field"], display_unit_index=case["index"]
        )

    if case["error"] is None:
        attach()
        assert output == case["output"]
    else:
        with pytest.raises(ValueError) as error:
            attach()
        assert str(error.value) == case["error"]
        assert output == case["item"]
    assert case == before


@pytest.mark.parametrize("case", FROZEN["context_cases"], ids=lambda value: value["name"])
def test_python_context_preserves_all_original_inputs(case):
    before = deepcopy(case)
    assert (
        reading_draft_with_sources(case["draft"], case["plan"], case["segments"]) == case["output"]
    )
    assert case == before


def test_context_is_not_support_validation_and_excerpt_is_not_truncation():
    contexts = {case["name"]: case for case in FROZEN["context_cases"]}
    invalid = contexts["indices-5"]["output"]
    assert invalid["summary_source_context"] == []
    assert invalid["takeaways"][0]["source_context"] == []
    # Invalid model references remain present for the actual downstream validator to reject.
    assert invalid["summary_source_indices"] == [True, False, 1.0, -1, 6, "2", None]
    excerpts = {case["name"]: case for case in FROZEN["excerpt_cases"]}
    complete = excerpts["all-support-preserved"]["output"]["source_evidence"]
    assert complete["display_unit_index"] == 2
    assert [len(unit["text"]) for unit in complete["units"]][:2] == [1, 900]
    assert excerpts["reject-long-selected-not-truncated"]["error"] is not None
    assert excerpts["unicode-0"]["error"] is None  # Twelve codepoints, six graphemes.
    assert excerpts["unicode-1"]["error"] is not None  # Six precomposed codepoints.


@pytest.mark.parametrize("case", FROZEN["catalog_cases"], ids=lambda value: value["name"])
def test_python_catalog_parity_and_full_planning_projection(case):
    before = deepcopy(case)
    if case["error"] is not None:
        with pytest.raises(ValueError) as error:
            build_spine_source_catalog(case["segments"], excerpt_characters=case["bound"])
        assert str(error.value) == case["error"]
    else:
        output = build_spine_source_catalog(case["segments"], excerpt_characters=case["bound"])
        if case["full"]:
            output = [
                {**row, "text": case["segments"][row["source_index"]]["text"]} for row in output
            ]
        assert output == case["output"]
        assert all(set(row) == {"source_index", "start_seconds", "text"} for row in output)
    assert case == before


def test_check_mode_refuses_missing_or_modified_fixture_without_writes(tmp_path, monkeypatch):
    target = tmp_path / "EvidenceContextParity.json"
    monkeypatch.setattr(exporter, "TARGET", target)
    monkeypatch.setattr("sys.argv", ["export_mobile_evidence_fixtures.py", "--check"])
    with pytest.raises(SystemExit, match="drift"):
        exporter.main()
    assert not target.exists()
    target.write_text("altered")
    with pytest.raises(SystemExit, match="drift"):
        exporter.main()
    assert target.read_text() == "altered"
    target.write_bytes(exporter.fixture_bytes())
    exporter.main()
