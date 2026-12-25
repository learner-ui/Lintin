import hashlib
import json
from unittest.mock import Mock

import pytest

from podcast_news_lab.knowledge_benchmark_replay import FrozenPlanReplay, load_frozen_planner


def planner():
    return {
        "task": "benchmark.knowledge.plan",
        "status": "SUCCEEDED",
        "valid": True,
        "run_id": "prior-plan",
        "episode_id": 1,
        "model": "configured-model",
        "prompt_version": "plan-v1",
        "input_sha256": hashlib.sha256(b"sys\n\nuser").hexdigest(),
        "output": {"outline": [{"title": "Original"}]},
    }


def test_replay_is_zero_call_identified_copy_and_delegates_only_expansion():
    delegate = Mock(return_value={"result": "new generation"})
    replay = FrozenPlanReplay(delegate, planner())
    kwargs = dict(
        task="knowledge.plan", episode_id=1, prompt_version="plan-v1", system="sys", user="user"
    )
    result = replay(**kwargs)
    assert result["reused"] is True
    assert result["run_id"] == "prior-plan"
    delegate.assert_not_called()
    result["output"]["outline"].clear()
    assert replay(**kwargs)["output"]["outline"] == [{"title": "Original"}]
    assert replay(task="knowledge") == {"result": "new generation"}
    delegate.assert_called_once_with(task="knowledge")


@pytest.mark.parametrize(
    "field,value", [("user", "changed"), ("episode_id", 2), ("prompt_version", "plan-v2")]
)
def test_changed_replay_identity_fails_without_calling_provider(field, value):
    delegate = Mock()
    replay = FrozenPlanReplay(delegate, planner())
    kwargs = dict(
        task="knowledge.plan", episode_id=1, prompt_version="plan-v1", system="sys", user="user"
    )
    kwargs[field] = value
    with pytest.raises(ValueError, match="no request sent"):
        replay(**kwargs)
    delegate.assert_not_called()


def test_failed_planner_cannot_be_reused():
    with pytest.raises(ValueError, match="validated"):
        FrozenPlanReplay(Mock(), {**planner(), "status": "FAILED"})


def test_loader_requires_managed_root_hash_episode_and_model(tmp_path):
    path = tmp_path / "old.json"
    data = json.dumps([planner()]).encode()
    path.write_bytes(data)
    case = {
        "episode_id": 1,
        "frozen_plan_report": "old.json",
        "frozen_plan_report_sha256": hashlib.sha256(data).hexdigest(),
    }
    assert load_frozen_planner(tmp_path, case, "configured-model") == planner()
    with pytest.raises(ValueError, match="model"):
        load_frozen_planner(tmp_path, case, "different-model")
    path.write_bytes(b"[]")
    with pytest.raises(ValueError, match="changed"):
        load_frozen_planner(tmp_path, case, "configured-model")
    with pytest.raises(ValueError, match="managed"):
        load_frozen_planner(tmp_path, {**case, "frozen_plan_report": "../outside.json"}, "x")
