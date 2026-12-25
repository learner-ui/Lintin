import json

import pytest

from podcast_news_lab.knowledge_spine_benchmark import frozen_reuse_stages, sha


def test_frozen_reuse_only_accepts_identified_intermediate_stages(tmp_path):
    stages = [{"episode_id": 12, "model": "gemini", "status": "SUCCEEDED", "valid": True,
               "run_id": "previous-plan", "task": "benchmark.knowledge.plan"}]
    path = tmp_path / "stages.json"
    path.write_text(json.dumps(stages))
    manifest = {"model": "gemini", "reuse_stages": {
        "12-repeat": {"file": path.name, "sha256": sha(path.read_bytes())},
    }}
    assert frozen_reuse_stages(tmp_path, manifest, "12", "repeat") == stages
    assert frozen_reuse_stages(tmp_path, manifest, "12", "first") == []
    stages[0]["task"] = "benchmark.knowledge"
    path.write_text(json.dumps(stages))
    with pytest.raises(ValueError, match="changed"):
        frozen_reuse_stages(tmp_path, manifest, "12", "repeat")
    manifest["reuse_stages"]["12-repeat"]["sha256"] = sha(path.read_bytes())
    with pytest.raises(ValueError, match="intermediate"):
        frozen_reuse_stages(tmp_path, manifest, "12", "repeat")
