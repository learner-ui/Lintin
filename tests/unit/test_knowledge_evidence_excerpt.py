from copy import deepcopy

import pytest
from test_knowledge_deterministic_evidence import _fixture, _output

from podcast_news_lab.episodes.knowledge_quote_evidence import resolve_deterministic_token_evidence
from podcast_news_lab.episodes.knowledge_source_windows import (
    _deterministic_evidence_expansion_plan,
    check_expansion_prompt_size,
)


def _case():
    _, _, plan = _fixture()
    for row in plan["global_evidence_window"]:
        row["text"] = "Full supporting evidence. " * 25
    output = _output(plan, qa_tokens=["g0", "g1"])
    output["qa"][0]["display_source_index"] = "g1"
    for ci, chapter in enumerate(output["mindmap"]["children"]):
        for ti, topic in enumerate(chapter["children"]):
            topic["children"][0]["display_source_index"] = f"t{ci}_{ti}_0"
    return plan, output


def _resolve(output, plan):
    return resolve_deterministic_token_evidence(
        output, plan, fact_max_units=None, global_max_units=None, separate_display_excerpt=True,
    )


def test_full_evidence_survives_long_quote_while_display_uses_selected_unit():
    plan, output = _case()
    before = deepcopy(output)
    result = _resolve(output, plan)
    item = result["qa"][0]
    units = item["source_evidence"]["units"]
    assert output == before
    assert len(units) == 2
    assert sum(len("".join(row["text"].split())) for row in units) > 800
    for unit, original in zip(units, plan["global_evidence_window"], strict=True):
        assert unit["text"] == original["text"]
        assert unit["source_segment_ids"] == original["_source_segment_ids"]
    assert item["source_quote_kind"] == "display_excerpt"
    assert item["source_quote"] == units[0]["text"].strip()
    assert item["start_seconds"] == units[0]["start_seconds"]
    assert "source_indices" not in item and "display_source_index" not in item
    with pytest.raises(ValueError, match="12 to 800"):
        resolve_deterministic_token_evidence(output, plan)


@pytest.mark.parametrize("value", [None, [], "g99", "t0_0_0"])
def test_display_field_is_ignored_and_server_anchor_is_used(value):
    plan, output = _case()
    output["qa"][0]["display_source_index"] = value
    result = _resolve(output, plan)
    assert result["qa"][0]["source_evidence"]["display_unit_index"] == 0


def test_full_evidence_still_rejects_cross_topic_sources():
    plan, output = _case()
    output["mindmap"]["children"][0]["children"][0]["children"][0]["source_indices"] = ["t0_1_0"]
    with pytest.raises(ValueError, match="out-of-scope"):
        _resolve(output, plan)


@pytest.mark.parametrize("key", ["source_evidence", "source_quote_kind", "source_quote"])
def test_model_cannot_forge_server_evidence(key):
    plan, output = _case()
    output["qa"][0][key] = "Forged evidence"
    with pytest.raises(ValueError):
        _resolve(output, plan)


def test_whole_unit_must_fit_display_bound_without_truncation():
    plan, output = _case()
    plan["global_evidence_window"][0]["text"] = "x" * 801
    before = deepcopy(output)
    with pytest.raises(ValueError, match="display excerpt"):
        _resolve(output, plan)
    assert output == before


def test_excerpt_candidate_preserves_all_global_units_past_old_sampling_budget():
    anchors, complete, _ = _fixture()
    from podcast_news_lab.episodes.knowledge_planning import validate_indexed_source_content_outline

    plan = validate_indexed_source_content_outline({"outline": [{
        "title": "Chapter", "source_index": 0, "preview": "Complete coverage.",
        "topics": [
            {"title": "First", "focus": "First scope.", "source_index": 0},
            {"title": "Second", "focus": "Second scope.", "source_index": 2},
        ],
    }]}, anchors)
    sampled = _deterministic_evidence_expansion_plan(
        plan, anchors, complete_segments=complete, global_max_nonspace_chars=100,
        topic_max_nonspace_chars=40,
    )
    full = _deterministic_evidence_expansion_plan(
        plan, anchors, complete_segments=complete, global_max_nonspace_chars=100,
        topic_max_nonspace_chars=40,
        complete_global_evidence=True,
    )
    assert sampled["global_evidence_window_meta"]["sampled"] is True
    meta = full["global_evidence_window_meta"]
    assert meta["sampled"] is False and meta["unit_count"] == meta["available_unit_count"]
    all_ids = {sid for row in full["global_evidence_window"] for sid in row["_source_segment_ids"]}
    assert all_ids == {
        row["segment_id"] for row in anchors
    }


def test_complete_support_uses_explicit_large_prompt_budget():
    with pytest.raises(ValueError, match="character budget"):
        check_expansion_prompt_size("", "x" * 300_001)
    check_expansion_prompt_size("", "x" * 300_001, maximum=800_000)
