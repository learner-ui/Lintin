from __future__ import annotations

import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_cleanup_fixtures", ROOT / "scripts/export_mobile_cleanup_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)


def test_cleanup_fixture_is_reproducible_from_production_owners():
    target = (
        ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/TranscriptCleanupParity.json"
    )
    actual = exporter.fixtures()
    assert actual == exporter.fixtures() == json.loads(target.read_bytes())
    assert {case["op"] for case in actual} == {
        "parse",
        "format",
        "numeric",
        "punctuation",
        "merge",
        "replay",
        "phonetic",
        "suspicious",
        "validate",
        "context",
        "batches",
    }
    validations = [case["expected"] for case in actual if case["op"] == "validate"]
    assert any(case.get("invalid") for case in validations)
    assert any(case.get("rejected_changes") for case in validations)
    assert any(case.get("entity_candidates") for case in validations)
