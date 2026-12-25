from __future__ import annotations

import importlib.util
import json
from dataclasses import asdict
from pathlib import Path

import pytest

from podcast_news_lab.prompts.registry import _DEFAULT_VERSIONS, get_prompt

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_prompt_export", ROOT / "scripts/export_mobile_prompts.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)


def test_export_contains_exact_defaults_not_latest_candidates() -> None:
    files = exporter.build_export()
    manifest = json.loads(files["manifest.json"])
    assert manifest["selection"] == "registry_defaults_only"
    assert {item["prompt_id"]: item["version"] for item in manifest["prompts"]} == dict(
        _DEFAULT_VERSIONS
    )
    assert len(manifest["prompts"]) == 21  # + bounded translation repair (2026-11-07)
    assert (
        get_prompt("episode.knowledge.spine.render").version
        == "episode-knowledge-spine-render-v13-one-thought-highlights"
    )
    assert "episode.summary/prompt.json" not in files
    assert "episode.knowledge.selection/prompt.json" not in files
    for entry in manifest["prompts"]:
        payload = json.loads(files[entry["path"]])
        definition = get_prompt(entry["prompt_id"])
        assert {key: payload[key] for key in asdict(definition)} == json.loads(
            exporter.json_bytes(asdict(definition))
        )
        assert exporter.sha256(files[entry["path"]]) == entry["sha256"]
        assert exporter.sha256((ROOT / entry["owner"]).read_bytes()) == entry["owner_sha256"]


def test_export_is_deterministic_and_both_copies_are_current() -> None:
    files = exporter.build_export()
    assert files == exporter.build_export()
    assert exporter.synchronize(exporter.CONTRACTS, files, check=True)
    assert exporter.synchronize(exporter.NATIVE, files, check=True)
    assert exporter.PARITY.read_bytes() == exporter.build_parity()


def test_parts_match_python_render_and_preserve_literal_braces() -> None:
    files = exporter.build_export()
    cases = json.loads(exporter.build_parity())
    assert len(cases) == 42
    for case in cases:
        payload = json.loads(files[f"{case['prompt_id']}/prompt.json"])
        for role in ("system", "user"):
            parts = payload[f"{role}_parts"]
            rendered = "".join(
                part["literal"] if "literal" in part else case["values"][part["field"]]
                for part in parts
            )
            assert rendered == case[role]
            reconstructed = "".join(
                part.get("literal", "{" + part.get("field", "") + "}") for part in parts
            )
            assert reconstructed == payload[f"{role}_template"]


def test_drift_check_does_not_write_and_rejects_stale_generated_files(tmp_path: Path) -> None:
    files = {"manifest.json": b"original"}
    assert not exporter.synchronize(tmp_path, files, check=True)
    assert not (tmp_path / "manifest.json").exists()
    assert exporter.synchronize(tmp_path, files, check=False)
    (tmp_path / "manifest.json").write_bytes(b"changed")
    assert not exporter.synchronize(tmp_path, files, check=True)
    assert (tmp_path / "manifest.json").read_bytes() == b"changed"
    (tmp_path / "obsolete.json").write_text("{}")
    with pytest.raises(ValueError, match="Unexpected generated files"):
        exporter.synchronize(tmp_path, files, check=False)
    assert (tmp_path / "obsolete.json").exists()


def test_parity_file_generation_preserves_unrelated_test_resources(tmp_path: Path) -> None:
    other = tmp_path / "other-fixture.json"
    other.write_bytes(b"untouched")
    assert exporter.synchronize_file(tmp_path / "PromptParity.json", b"fixture", check=False)
    assert other.read_bytes() == b"untouched"
