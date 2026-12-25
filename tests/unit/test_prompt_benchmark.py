from __future__ import annotations

import json

import pytest
from pydantic import ValidationError

from podcast_news_lab.prompt_benchmark import (
    PromptBenchmarkSuite,
    PromptCandidateSet,
    evaluate_prompt_case,
    main,
    run_prompt_benchmark,
)


def suite_payload() -> dict[str, object]:
    return {
        "schema_version": "prompt-benchmark-suite-v1",
        "name": "knowledge-dev",
        "cases": [
            {
                "case_id": "episode.knowledge.dev-001",
                "prompt_id": "episode.knowledge",
                "prompt_version": "episode-knowledge-v13-compact-podcast-summary",
                "split": "dev",
                "source_sha256": "a" * 64,
                "reference_output": {"summary": "参考摘要", "takeaways": ["事实甲"]},
                "structure_rules": [
                    {
                        "path": "$",
                        "expected_type": "object",
                        "required_keys": ["summary", "takeaways"],
                    },
                    {
                        "path": "takeaways",
                        "expected_type": "array",
                        "min_size": 1,
                        "max_size": 2,
                    },
                ],
                "fact_rules": [
                    {"path": "summary", "values": ["事实甲"], "expectation": "present"},
                    {"path": "$", "values": ["虚构数字"], "expectation": "absent"},
                ],
            }
        ],
    }


def test_evaluate_prompt_case_scores_structure_and_facts_deterministically() -> None:
    suite = PromptBenchmarkSuite.model_validate(suite_payload())

    result = evaluate_prompt_case(
        suite.cases[0],
        {"summary": "本集确认事实甲。", "takeaways": ["事实甲的影响"]},
    )

    assert result["passed"] is True
    assert result["scores"] == {
        "structure": 15.0,
        "factual": 30.0,
        "deterministic_total": 45.0,
    }


def test_evaluate_prompt_case_reports_type_size_and_fact_failures() -> None:
    suite = PromptBenchmarkSuite.model_validate(suite_payload())

    result = evaluate_prompt_case(
        suite.cases[0],
        {"summary": "出现虚构数字", "takeaways": "不是数组"},
    )

    assert result["passed"] is False
    assert result["scores"]["structure"] == 7.5
    assert result["scores"]["factual"] == 0.0
    assert result["structure_rules"][1]["reason"].startswith("expected array")


def test_run_prompt_benchmark_reports_missing_and_unknown_candidates() -> None:
    suite = PromptBenchmarkSuite.model_validate(suite_payload())
    candidates = PromptCandidateSet.model_validate(
        {
            "schema_version": "prompt-benchmark-candidates-v1",
            "outputs": [{"case_id": "unknown.case", "output": "unused"}],
        }
    )

    report = run_prompt_benchmark(suite, candidates, split="dev")

    assert report["passed"] is False
    assert report["missing_case_ids"] == ["episode.knowledge.dev-001"]
    assert report["unknown_candidate_case_ids"] == ["unknown.case"]
    assert report["scores"]["deterministic_total"] == 0.0


def test_suite_rejects_duplicate_case_ids_and_invalid_hashes() -> None:
    payload = suite_payload()
    payload["cases"] = [payload["cases"][0], payload["cases"][0]]
    with pytest.raises(ValidationError, match="case_id values must be unique"):
        PromptBenchmarkSuite.model_validate(payload)

    invalid = suite_payload()
    invalid["cases"][0]["source_sha256"] = "not-a-hash"
    with pytest.raises(ValidationError, match="source_sha256"):
        PromptBenchmarkSuite.model_validate(invalid)


def test_benchmark_cli_writes_report_and_enforces_threshold(tmp_path) -> None:
    suite_path = tmp_path / "suite.json"
    candidate_path = tmp_path / "candidates.json"
    report_path = tmp_path / "reports" / "report.json"
    suite_path.write_text(json.dumps(suite_payload()), encoding="utf-8")
    candidate_path.write_text(
        json.dumps(
            {
                "schema_version": "prompt-benchmark-candidates-v1",
                "outputs": [
                    {
                        "case_id": "episode.knowledge.dev-001",
                        "output": {
                            "summary": "事实甲",
                            "takeaways": ["事实甲的影响"],
                        },
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    exit_code = main(
        [
            str(suite_path),
            str(candidate_path),
            "--split",
            "dev",
            "--fail-under",
            "45",
            "--output",
            str(report_path),
        ]
    )

    report = json.loads(report_path.read_text(encoding="utf-8"))
    assert exit_code == 0
    assert report["threshold_passed"] is True
    assert report["scores"]["deterministic_total"] == 45.0


def test_benchmark_cli_returns_error_for_invalid_suite(tmp_path, capsys) -> None:
    suite_path = tmp_path / "suite.json"
    candidate_path = tmp_path / "candidates.json"
    suite_path.write_text("{}", encoding="utf-8")
    candidate_path.write_text("{}", encoding="utf-8")

    exit_code = main([str(suite_path), str(candidate_path)])

    assert exit_code == 2
    assert "prompt benchmark error" in capsys.readouterr().err
