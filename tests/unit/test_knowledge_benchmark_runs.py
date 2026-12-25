import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from podcast_news_lab.knowledge_benchmark import (
    BenchmarkRuns,
    GenerationBudget,
    benchmark_single_request_max_chars,
    main,
    validate_frozen_plan,
    validate_token_evidence_protocol,
)
from podcast_news_lab.prompt_registry import get_prompt


@pytest.mark.parametrize(
    "task,audit", [("knowledge", None), ("knowledge.map", None), ("knowledge", "knowledge.reduce")]
)
def test_benchmark_preserves_transport_task_but_never_publishes(tmp_path, task, audit):
    class Runs:
        def run(self, **kwargs):
            assert kwargs["task"] == task
            assert kwargs["audit_task"] == "benchmark." + (audit or task)
            output = kwargs["output_validator"]({"outline": []})
            return {
                "run_id": "run",
                "latency_ms": 1,
                "usage": {},
                "model": "model",
                "output": output,
            }

    destination = tmp_path / "report.json"
    runner = BenchmarkRuns(Runs(), destination)
    args = dict(
        task=task,
        system="private input",
        user="private input",
        episode_id=1,
        prompt_version="v1",
        output_validator=lambda output: output,
    )
    if audit:
        args["audit_task"] = audit
    assert runner(**args)["run_id"] == "run"
    assert "private input" not in destination.read_text()
    assert json.loads(destination.read_text())[0]["valid"] is True


def test_rejected_output_is_retained_without_hiding_failure(tmp_path):
    class Runs:
        def run(self, **kwargs):
            return kwargs["output_validator"]({"bad": True})

    def reject(output):
        raise ValueError("Chapter mismatch")

    destination = tmp_path / "report.json"
    with pytest.raises(ValueError, match="Chapter mismatch"):
        BenchmarkRuns(Runs(), destination)(
            task="knowledge",
            system="",
            user="",
            episode_id=1,
            prompt_version="v1",
            output_validator=reject,
        )
    report = json.loads(destination.read_text())[0]
    assert report["status"] == "FAILED"
    assert report["output"] == {"bad": True}
    assert report["validation_error"] == "Chapter mismatch"
    assert report["usage"] is None


def test_version_mismatch_is_refused_before_budget_and_provider(tmp_path):
    class Runs:
        def run(self, **kwargs):
            pytest.fail("A mislabeled candidate must never contact the provider")

    destination = tmp_path / "case-new.json"
    runner = BenchmarkRuns(
        Runs(), destination, GenerationBudget(tmp_path, ["case"], 2),
        expected_prompt_versions={"knowledge": "frozen-v38"},
    )
    with pytest.raises(ValueError, match="Actual prompt version differs"):
        runner(
            task="knowledge", episode_id=1, prompt_version="wrong-v36", system="", user=""
        )
    assert not destination.exists()
    assert runner.attempts == []


def test_successful_report_stores_validator_output(tmp_path):
    class Runs:
        def run(self, **kwargs):
            return {
                "run_id": "run",
                "latency_ms": 1,
                "usage": {},
                "model": "model",
                "output": kwargs["output_validator"]({"raw": True}),
            }

    destination = tmp_path / "report.json"
    result = BenchmarkRuns(Runs(), destination)(
        task="knowledge",
        system="",
        user="",
        episode_id=1,
        prompt_version="v1",
        output_validator=lambda output: {"canonical": output["raw"]},
    )

    assert result["output"] == {"canonical": True}
    report = json.loads(destination.read_text())[0]
    assert report["output"] == {"canonical": True}
    assert report["valid"] is True


def test_budget_counts_failed_and_interrupted_calls_before_network(tmp_path):
    (tmp_path / "case-old.json").write_text(
        json.dumps([{"status": "FAILED"}, {"status": "RUNNING"}])
    )

    class Runs:
        def run(self, **kwargs):
            pytest.fail("Exhausted budget must not contact a provider")

    runner = BenchmarkRuns(
        Runs(), tmp_path / "case-new.json", GenerationBudget(tmp_path, ["case"], 2)
    )
    with pytest.raises(ValueError, match="budget exhausted"):
        runner(task="knowledge", system="", user="", episode_id=1, prompt_version="v1")


def test_running_reservation_is_persisted_before_provider_and_survives_interrupt(tmp_path):
    destination = tmp_path / "case-new.json"

    class Runs:
        def run(self, **kwargs):
            assert json.loads(destination.read_text())[0]["status"] == "RUNNING"
            raise KeyboardInterrupt

    runner = BenchmarkRuns(Runs(), destination, GenerationBudget(tmp_path, ["case"], 1))
    args = dict(task="knowledge", system="", user="", episode_id=1, prompt_version="v1")
    with pytest.raises(KeyboardInterrupt):
        runner(**args)
    with pytest.raises(ValueError, match="budget exhausted"):
        runner(**args)


def test_concurrent_reports_cannot_overspend_shared_budget(tmp_path):
    class Runs:
        def run(self, **kwargs):
            return {"run_id": "fake", "latency_ms": 1, "usage": {}, "model": "fake"}

    def run(index):
        runner = BenchmarkRuns(
            Runs(), tmp_path / f"case-{index}.json", GenerationBudget(tmp_path, ["case"], 2)
        )
        try:
            runner(task="knowledge", system="", user="", episode_id=1, prompt_version="v1")
            return True
        except ValueError as exc:
            assert "budget exhausted" in str(exc)
            return False

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sum(pool.map(run, range(4))) == 2
    assert sum(len(json.loads(path.read_text())) for path in tmp_path.glob("*.json")) == 2


def test_paid_opt_in_is_required_before_inspecting_files_or_providers(monkeypatch):
    monkeypatch.setattr("sys.argv", ["benchmark", "absent.json", "--case", "1", "--label", "v1"])
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_requires_the_frozen_complete_text_protocol(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v41",
            "--allow-paid-text-generation",
            "--token-evidence",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_v2_requires_the_frozen_complete_text_protocol(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v42",
            "--allow-paid-text-generation",
            "--token-evidence-v2",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_v3_requires_the_frozen_complete_text_protocol(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v43",
            "--allow-paid-text-generation",
            "--token-evidence-v3",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_v4_requires_the_frozen_complete_text_protocol(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v44",
            "--allow-paid-text-generation",
            "--token-evidence-v4",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_v5_requires_the_frozen_complete_text_protocol(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v45",
            "--allow-paid-text-generation",
            "--token-evidence-v5",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_v6_requires_the_frozen_complete_text_protocol(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v49",
            "--allow-paid-text-generation",
            "--token-evidence-v6",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_editorial_plan_v18_requires_token_evidence_v6(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v18",
            "--allow-paid-text-generation",
            "--editorial-plan-v18",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_editorial_plan_v19_requires_token_evidence_v6(monkeypatch):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark",
            "absent.json",
            "--case",
            "1",
            "--label",
            "v19",
            "--allow-paid-text-generation",
            "--editorial-plan-v19",
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_token_evidence_v5_can_use_a_fresh_planner_but_legacy_modes_cannot():
    validate_token_evidence_protocol(
        [False, False, False, False, True],
        source_evidence_v15=True,
        complete_source_text=True,
        reuse_frozen_plan=False,
    )
    with pytest.raises(ValueError, match="v1-v4"):
        validate_token_evidence_protocol(
            [False, False, False, True, False],
            source_evidence_v15=True,
            complete_source_text=True,
            reuse_frozen_plan=False,
        )


@pytest.mark.parametrize("mode", [5, 6, 7])
def test_token_evidence_v6_can_use_a_fresh_planner(mode):
    validate_token_evidence_protocol(
        [index == mode for index in range(1, 8)],
        source_evidence_v15=True,
        complete_source_text=True,
        reuse_frozen_plan=False,
    )


@pytest.mark.parametrize("extra", [[], ["--token-evidence-v5"], ["--editorial-plan-v16"]])
def test_visible_budget_refuses_incomplete_protocol_before_opening_manifest(monkeypatch, extra):
    monkeypatch.setattr(
        "sys.argv",
        [
            "benchmark", "absent.json", "--case", "1", "--label", "v48",
            "--allow-paid-text-generation", "--evidence-budget-v1", *extra,
        ],
    )
    with pytest.raises(SystemExit) as exc:
        main()
    assert exc.value.code == 2


def test_changed_candidate_is_refused_before_using_held_out_sources():
    with pytest.raises(ValueError, match="Frozen candidate changed"):
        validate_frozen_plan(Path(__file__).resolve().parents[2], {"prompt_file_sha256": "changed"})


@pytest.mark.parametrize("changed_key", [
    "chapters_file_sha256", "experiment_versions_file_sha256", "evidence_excerpt_file_sha256",
    "outline_validation_file_sha256", "expansion_legacy_file_sha256",
])
def test_optional_runtime_hashes_freeze_the_v29_execution_contract(changed_key):
    project = Path(__file__).resolve().parents[2]
    files = {
        "src/podcast_news_lab/prompts/knowledge_plan.py": "prompt_file_sha256",
        "src/podcast_news_lab/prompts/knowledge_editorial.py": "base_prompt_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_planning.py": "planner_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_chapters.py": "chapters_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_service.py": "knowledge_service_file_sha256",
        "src/podcast_news_lab/knowledge_benchmark.py": "benchmark_file_sha256",
        "src/podcast_news_lab/prompts/registry.py": "registry_file_sha256",
        "src/podcast_news_lab/episodes/knowledge_evidence_excerpt.py": (
            "evidence_excerpt_file_sha256"
        ),
        "src/podcast_news_lab/episodes/knowledge_outline_validation.py": (
            "outline_validation_file_sha256"
        ),
        "src/podcast_news_lab/prompts/knowledge_expansion_legacy.py": (
            "expansion_legacy_file_sha256"
        ),
        "src/podcast_news_lab/episodes/knowledge_experiment_versions.py": (
            "experiment_versions_file_sha256"
        ),
    }
    candidate = {
        key: hashlib.sha256((project / relative).read_bytes()).hexdigest()
        for relative, key in files.items()
    }
    candidate.update(
        plan_version="episode-chapter-outline-v11-ordered-source-boundaries",
        knowledge_version="episode-knowledge-v29-ordered-source-boundaries",
    )
    validate_frozen_plan(
        project,
        candidate,
        plan_version="episode-chapter-outline-v11-ordered-source-boundaries",
        knowledge_version="episode-knowledge-v29-ordered-source-boundaries",
    )
    candidate[changed_key] = "changed"
    with pytest.raises(ValueError, match="Frozen candidate changed"):
        validate_frozen_plan(project, candidate)


@pytest.mark.parametrize("value", [True, 159_999, 800_001, "250000"])
def test_benchmark_full_input_override_requires_a_bounded_integer(value):
    with pytest.raises(ValueError, match="full-input override"):
        benchmark_single_request_max_chars({"single_request_max_chars": value})


def test_benchmark_full_input_override_is_explicit_and_bounded():
    assert benchmark_single_request_max_chars({}) == 160_000
    assert benchmark_single_request_max_chars({"single_request_max_chars": 250_000}) == 250_000


@pytest.mark.parametrize(
    "version", ["episode-knowledge-v17-narrative-density", "episode-knowledge-v18-column-hierarchy"]
)
def test_candidate_is_versioned_and_not_promoted_before_held_out_validation(version):
    previous = get_prompt("episode.knowledge", "episode-knowledge-v19-three-level-chapters")
    candidate = get_prompt("episode.knowledge", version)
    assert previous.version == "episode-knowledge-v19-three-level-chapters"
    assert get_prompt("episode.knowledge").version != candidate.version
    rendered = candidate.render(
        source_meta_json="{}", transcript="Source facts", language_instructions="English"
    )
    assert rendered.user.endswith(
        previous.render(
            source_meta_json="{}", transcript="Source facts", language_instructions="English"
        ).user
    )
    assert "每家/合计/平均" in rendered.system
    assert "outline" in rendered.system and "mindmap" in rendered.system
