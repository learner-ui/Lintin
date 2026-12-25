from copy import deepcopy

import pytest

pytest.importorskip("gepa")

from experiments.knowledge_reference_lab.takeaways_gepa import (  # noqa: E402
    TakeawaysAdapter,
    review_score,
    validate_source_quotes,
)


def review():
    return {
        "coverage": [{"id": 0, "status": "covered", "evidence": "t1 supports the idea"}],
        "fidelity": [
            {
                "index": 0,
                "status": "grounded",
                "source_quote": "计划推出",
                "evidence": "t1 retains planned status",
            }
        ],
        "compression": "good",
        "distinctness": "good",
        "source_language": "good",
        "feedback": "Keep the source qualification.",
    }


def test_search_score_penalizes_scope_errors_and_wrong_language():
    original = review()
    changed = deepcopy(original)
    changed["fidelity"][0]["status"] = "overstated"
    assert review_score(changed, 1, 1) < review_score(original, 1, 1)
    changed["source_language"] = "poor"
    assert review_score(changed, 1, 1) == 0


def test_review_rejects_missing_items_or_evidence():
    value = review()
    with pytest.raises(ValueError):
        review_score(value, 2, 1)
    value["coverage"][0]["evidence"] = ""
    with pytest.raises(ValueError):
        review_score(value, 1, 1)


def test_adapter_keeps_reference_out_of_generation_and_preserves_failures(tmp_path):
    calls = []

    def benchmark(**kwargs):
        calls.append(kwargs)
        value = (
            review()
            if kwargs["task"].endswith("review")
            else {"takeaways": [{"text": "计划推出", "topic_ids": ["t1"]}]}
        )
        return {"output": kwargs["output_validator"](value)}

    adapter = TakeawaysAdapter(benchmark, tmp_path)
    sample = {
        "episode_id": 1,
        "user": "original transcript",
        "groups": [{"topic_id": "t1", "source_ranges": [{"text": "计划推出，等待批准。"}]}],
        "reference": ["REFERENCE_ONLY_SENTINEL"],
    }
    result = adapter.evaluate([sample], {"system_prompt": "general rules"}, True)
    assert result.scores == [1]
    assert "REFERENCE_ONLY_SENTINEL" not in calls[0]["user"]
    assert "REFERENCE_ONLY_SENTINEL" in calls[1]["user"]
    assert all(call["provider_id"] == 7 for call in calls)

    def fail(**kwargs):
        raise ValueError("invalid output")

    adapter.benchmark = fail
    failed = adapter.evaluate([sample], {"system_prompt": "general rules"}, True)
    assert failed.scores == [0]
    assert failed.trajectories[0]["status"] == "FAILED"


def test_review_quote_must_match_source():
    with pytest.raises(ValueError):
        validate_source_quotes(review(), [{"source_ranges": [{"text": "已经推出"}]}])


def test_proposer_uses_json_provider_contract(tmp_path):
    def benchmark(**kwargs):
        assert kwargs["json_output"] is True
        assert kwargs["episode_id"] is None
        return {"output": kwargs["output_validator"]({"system_prompt": "improved generic rules"})}

    adapter = TakeawaysAdapter(benchmark, tmp_path)
    assert adapter.propose({"system_prompt": "old"}, {}, ["system_prompt"]) == {
        "system_prompt": "improved generic rules"
    }
