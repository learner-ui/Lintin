from __future__ import annotations

import hashlib
import importlib.util
import json
from copy import deepcopy
from pathlib import Path

import pytest

from podcast_news_lab.episodes.knowledge_chapters import validate_chapter_identity

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_chapter_fixtures", ROOT / "scripts/export_mobile_chapter_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)


def test_frozen_fixture_is_deterministic_and_pins_source():
    payload = exporter.fixture_bytes()
    assert payload == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    fixture = json.loads(payload)
    assert (
        fixture["source_sha256"]
        == hashlib.sha256((ROOT / fixture["source"]).read_bytes()).hexdigest()
    )
    cases = fixture["cases"]
    assert len(cases) >= 80
    assert len({case["name"] for case in cases}) == len(cases)


@pytest.mark.parametrize("case", exporter.build_fixture()["cases"], ids=lambda item: item["name"])
def test_real_python_validator_matches_frozen_verdict_without_mutation(case):
    before = deepcopy(case["output"])
    options = {
        "require_three_level": case["strict"],
        "allowed_times": None if case["allowed_times"] is None else set(case["allowed_times"]),
    }
    if case["error"] is None:
        assert validate_chapter_identity(case["output"], **options) == before
    else:
        with pytest.raises(ValueError) as error:
            validate_chapter_identity(case["output"], **options)
        assert str(error.value) == case["error"]
    assert case["output"] == before


def test_fixture_covers_critical_positive_and_negative_contracts():
    cases = {case["name"]: case for case in exporter.build_fixture()["cases"]}
    for name in [
        "strict-valid",
        "grouped-strict-valid",
        "long-grouped-episode",
        "equal-times",
        "unknown-between-valid",
        "recursive-facts-valid",
        "empty-valid",
    ]:
        assert cases[name]["error"] is None, name
    for name in [
        "unicode-normalization-not-identity",
        "precise-integer-order",
        "empty-source",
        "nested-group",
        "strict-nested-fact",
        "boolean-node-vs-zero",
        "boolean-outline-vs-zero",
        "unknown-between",
    ]:
        assert cases[name]["error"] is not None, name
    assert len(cases["long-grouped-episode"]["output"]["outline"]) == 15


def test_check_mode_is_read_only_and_detects_drift(tmp_path, monkeypatch):
    target = tmp_path / "ChapterIdentityParity.json"
    monkeypatch.setattr(exporter, "TARGET", target)
    monkeypatch.setattr("sys.argv", ["export_mobile_chapter_fixtures.py", "--check"])
    with pytest.raises(SystemExit, match="drift"):
        exporter.main()
    assert not target.exists()
    target.write_bytes(exporter.fixture_bytes())
    exporter.main()
    target.write_bytes(b"modified")
    with pytest.raises(SystemExit, match="drift"):
        exporter.main()
    assert target.read_bytes() == b"modified"
