import json
from types import SimpleNamespace

import pytest

from experiments.knowledge_reference_lab.reserve_mature_benchmark import run_reserve_generation


@pytest.mark.parametrize("fails", [False, True])
@pytest.mark.parametrize("publishes", [False, True])
def test_reserve_guard_checks_real_state_even_after_generation_failure(capsys, fails, publishes):
    publication = {"run_id": "existing-run"}
    reads = []

    def latest(episode_id, task):
        reads.append((episode_id, task))
        return dict(publication)

    def generate(episode_id, provider_id):
        assert (episode_id, provider_id) == (3982, 7)
        if publishes:
            publication["run_id"] = "wrongly-published-run"
        if fails:
            raise ValueError("strict rejection")
        return {"run_id": "benchmark-run"}

    kwargs = dict(
        service=SimpleNamespace(generate=generate),
        persistence=SimpleNamespace(latest_ai_output=latest),
        episode_id=3982,
        provider_id=7,
        destination="report.json",
    )
    if publishes:
        with pytest.raises(RuntimeError, match="changed published"):
            run_reserve_generation(**kwargs)
    elif fails:
        with pytest.raises(ValueError, match="strict rejection"):
            run_reserve_generation(**kwargs)
    else:
        assert run_reserve_generation(**kwargs)["run_id"] == "benchmark-run"
    assert reads == [(3982, "knowledge"), (3982, "knowledge")]
    assert json.loads(capsys.readouterr().out)["published_knowledge_unchanged"] is not publishes
