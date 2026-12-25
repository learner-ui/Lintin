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
    "mobile_chunk_fixtures", ROOT / "scripts/export_mobile_chunk_fixtures.py"
)
assert SPEC and SPEC.loader
exporter = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(exporter)
FROZEN = json.loads(exporter.TARGET.read_bytes())


def test_fixture_reproducibility_ownership_and_defaults():
    assert exporter.fixture_bytes() == exporter.fixture_bytes() == exporter.TARGET.read_bytes()
    assert len(FROZEN["cases"]) == len({c["name"] for c in FROZEN["cases"]}) == 127
    assert {c["operation"] for c in FROZEN["cases"]} == {"chunks", "aggregate", "plan"}
    prompt = get_prompt("episode.knowledge.spine.plan")
    assert FROZEN["default_plan_constraints"] == list(prompt.constraints)
    assert FROZEN["default_plan_version"] == prompt.version
    for path, digest in FROZEN["source_sha256"].items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == digest


@pytest.mark.parametrize("case", FROZEN["cases"], ids=lambda c: c["name"])
def test_production_results_errors_and_lossless_source(case):
    args = deepcopy(case["arguments"])
    if case["error"] is None:
        assert exporter.evaluate(case["operation"], args) == case["output"]
        if case["operation"] == "chunks":
            pieces = [p for c in case["output"] for p in c["sections"]]
            for index, section in enumerate(args["sections"]):
                expected = "".join(p for p in section["paragraphs"] if p.strip())
                actual = "".join(p["text"] for p in pieces if p["section_order"] == index)
                assert actual == expected
            for chunk in case["output"]:
                assert (
                    len(json.dumps({"sections": chunk["sections"]}, ensure_ascii=False))
                    == chunk["char_count"]
                )
                assert all("text" not in item for item in chunk["payload"]["sections"])
    else:
        with pytest.raises(ValueError) as error:
            exporter.evaluate(case["operation"], args)
        assert str(error.value) == case["error"]
    assert args == case["arguments"]


def test_character_packing_does_not_claim_a_token_or_hard_request_limit():
    cases = {c["name"]: c for c in FROZEN["cases"]}
    oversized = cases["chunks-oversize-metadata"]["output"]
    assert len(oversized) == 1
    assert oversized[0]["char_count"] > 256
    assert oversized[0]["sections"][0]["text"] == "x"
    assert len(cases["chunks-exact-packing--1"]["output"]) == 2
    assert len(cases["chunks-exact-packing-0"]["output"]) == 1
    assert len(cases["chunks-exact-packing-1"]["output"]) == 1
    unicode_pieces = cases["chunks-unicode-heading-identity"]["output"][0]["sections"]
    assert [p["start_seconds"] for p in unicode_pieces] == [3, 4]


def test_planning_entry_enforces_existing_requirements_without_replacing_rules():
    cases = {c["name"]: c for c in FROZEN["cases"]}
    assert cases["plan-default-format-interview"]["error"] is None
    assert (
        cases["plan-default-editorial-preview"]["error"]
        == "Reading plan requires transcript editorial profile"
    )
    assert (
        cases["plan-legacy-summary-01"]["error"]
        == "Editorial spine v2 requires chapter-level preview"
    )


@pytest.mark.parametrize(
    "model,spine,size,route",
    [
        ("other", False, 160000, "single"),
        ("other", False, 160001, "map_reduce"),
        ("gemini", False, 800000, "single"),
        ("gemini", False, 800001, "map_reduce"),
        ("gemini", True, 800001, "spine"),
    ],
)
def test_production_character_route_is_not_a_model_token_gate(
    tmp_path, monkeypatch, model, spine, size, route
):
    from types import SimpleNamespace

    from podcast_news_lab.episodes import knowledge_service

    # Observe actual generate routing, without DB/credentials/providers or generated output.
    transcript = tmp_path / "synthetic.md"
    transcript.write_text("x" * size)
    monkeypatch.delenv("PNLAB_GEMINI_SINGLE_REQUEST_MAX_CHARS", raising=False)
    monkeypatch.setattr(knowledge_service, "extract_outline", lambda *a, **k: [])
    instance = knowledge_service.EpisodeKnowledgeService.__new__(
        knowledge_service.EpisodeKnowledgeService
    )
    instance.episode_loader = lambda _: dict(
        title="Synthetic",
        podcast_title="Test",
        podcast_author="Test",
        description="",
        duration_seconds=1,
    )
    instance.corrected_path = lambda _: transcript
    instance.single_request_max_chars = 160000
    instance.spine_for_gemini = spine
    instance.source_evidence_anchors = False
    instance.configured_provider = lambda _: (None, dict(model=model), "")
    instance.transcript_segments = lambda _: (
        [] if not spine else [dict(id="s0", text="Synthetic source", start_seconds=0)]
    )
    instance.detect_language = lambda _: "en"
    instance.language_instructions = lambda _: "Keep original language"
    instance.data_root = tmp_path
    instance.plain_text = lambda value: value
    instance.get_prompt = get_prompt
    instance.run_ai = lambda **kwargs: dict(route="single", task=kwargs["task"])
    instance._map_reduce = lambda *args, **kwargs: dict(route="map_reduce")
    instance.spine_generation = SimpleNamespace(
        generate=lambda *args, **kwargs: dict(route="spine")
    )
    assert instance.generate(1, provider_id=None)["route"] == route
