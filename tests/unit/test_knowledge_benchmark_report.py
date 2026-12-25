import json

import pytest

from podcast_news_lab.knowledge_benchmark_report import (
    build_report,
    distribution,
    repeat_stability,
    tree_metrics,
)


def sample():
    return {
        "outline": [{"title": "Chapter", "start_seconds": 12.5, "preview": "Preview"}],
        "mindmap": {
            "name": "Root",
            "children": [
                {
                    "name": "Chapter",
                    "timestamp": 12.5,
                    "children": [{"name": "A topic", "children": [{"name": "A fact"}]}],
                }
            ],
        },
    }


def test_descriptive_metrics_do_not_claim_semantic_similarity():
    output = sample()
    result = tree_metrics(output)
    assert result["outline_mindmap_identity"] is True
    assert result["identity_is_not_semantic_similarity"] is True
    assert result["fact_characters"]["median"] == 5
    output["outline"][0]["title"] = "Different"
    assert tree_metrics(output)["outline_mindmap_identity"] is False
    assert distribution([]) is None


def test_three_content_levels_exclude_episode_root_and_optional_parts():
    output = sample()
    before = json.dumps(output)
    result = tree_metrics(output)
    assert result["three_level_structure"] is True
    assert result["fact_counts_by_topic"] == [[1]]
    assert result["content_leaf_depths"]["min"] == 3
    assert result["content_leaf_depths"]["max"] == 3
    assert result["topics_without_facts"] == []
    assert json.dumps(output) == before
    output["mindmap"]["children"] = [
        {"kind": "group", "name": "Part", "children": output["mindmap"]["children"]}
    ]
    grouped = tree_metrics(output)
    assert grouped["three_level_structure"] is True
    assert grouped["content_leaf_depths"] == result["content_leaf_depths"]


def test_canonical_topic_title_is_counted_without_mutating_output():
    output = sample()
    topic = output["mindmap"]["children"][0]["children"][0]
    topic["title"] = topic.pop("name")
    before = json.dumps(output)

    result = tree_metrics(output)

    assert result["topic_characters"]["median"] == 6
    assert result["three_level_structure"] is True
    assert json.dumps(output) == before


@pytest.mark.parametrize("topic", ["Legacy fact", {"name": "Bare topic", "children": []}])
def test_two_level_data_cannot_pass_as_collapsed_three_level_data(topic):
    output = sample()
    output["mindmap"]["children"][0]["children"].append(topic)
    result = tree_metrics(output)
    assert result["outline_mindmap_identity"] is True
    assert result["three_level_structure"] is False
    assert result["topics_without_facts"] == [[0, 1]]
    assert result["fact_counts_by_topic"] == [[1, 0]]
    assert result["content_leaf_depths"]["min"] == 2


def test_empty_chapters_and_deeper_trees_are_reported_without_flattening():
    output = sample()
    topic = output["mindmap"]["children"][0]["children"][0]
    topic["children"][0]["children"] = [{"name": "Deeper fact"}]
    result = tree_metrics(output)
    assert result["three_level_structure"] is False
    assert result["content_leaf_depths"]["max"] == 4
    assert result["fact_count"] == 1
    output["mindmap"]["children"][0]["children"] = []
    assert tree_metrics(output)["chapters_without_topics"] == [0]
    assert tree_metrics(output)["three_level_structure"] is False
    output["mindmap"]["children"] = []
    assert tree_metrics(output)["three_level_structure"] is False


@pytest.mark.parametrize("fact", ["", {"name": "  "}])
def test_empty_fact_padding_does_not_satisfy_three_levels(fact):
    output = sample()
    output["mindmap"]["children"][0]["children"][0]["children"] = [fact]
    assert tree_metrics(output)["three_level_structure"] is False


def test_repeat_stability_reports_count_variance_without_semantic_claims():
    stable = {
        "status": "SUCCEEDED",
        "measurements": {"chapter_count": 2, "topic_counts": [2, 3], "fact_count": 8},
    }
    changed = {
        "status": "SUCCEEDED",
        "measurements": {
            "chapter_count": 3,
            "topic_counts": [2, 3, 1],
            "fact_count": 9,
        },
    }
    failed = {"status": "FAILED", "measurements": None}

    result = repeat_stability([stable, changed, failed])

    assert result["run_count"] == 3
    assert result["successful_measured_runs"] == 2
    assert result["chapter_counts"] == [2, 3]
    assert result["topic_counts"] == [5, 6]
    assert result["fact_counts"] == [8, 9]
    assert result["chapter_count_stable"] is False
    assert result["topic_count_stable"] is False
    assert result["fact_count_stable"] is False
    assert result["counts_are_not_semantic_similarity"] is True

    singleton = repeat_stability([stable, failed])
    assert singleton["chapter_count_stable"] is None
    assert singleton["topic_count_stable"] is None
    assert singleton["fact_count_stable"] is None


def test_stage_diagnostics_preserves_plan_when_expansion_fails():
    from podcast_news_lab.knowledge_benchmark_report import stage_diagnostics

    plan = {
        "task": "benchmark.knowledge.plan", "status": "SUCCEEDED",
        "output": {"outline": [{"title": "An independent question", "topics": [{}, {}]}]},
    }
    failure = {
        "task": "benchmark.knowledge", "status": "FAILED",
        "validation_error": "Evidence exceeds the quote bound",
    }
    result = stage_diagnostics([plan, failure])
    assert result["outcome"] == "expansion_failed"
    assert result["planner"]["outline"][0]["topic_count"] == 2
    assert result["expansion"]["validation_error"] == failure["validation_error"]
    assert stage_diagnostics([plan])["outcome"] == "incomplete"
    rejected = dict(plan, status="FAILED", error_type="AIRunAlreadyRunning", output=None)
    assert stage_diagnostics([rejected])["outcome"] == "scheduling_failed"
    rejected["error_type"] = "ValueError"
    assert stage_diagnostics([rejected])["outcome"] == "planner_failed"


def test_missing_reference_and_failed_usage_never_become_passes_or_zero_cost(tmp_path):
    (tmp_path / "manifest.json").write_text(
        json.dumps(
            {
                "model": "test",
                "provider_id": 1,
                "cases": [{"case_id": "short", "split": "held_out", "duration_seconds": 600}],
            }
        )
    )
    (tmp_path / "references.json").write_text('{"cases":[]}')
    (tmp_path / "short-candidate.json").write_text(
        json.dumps(
            [
                {"status": "SUCCEEDED", "usage": {"total_tokens": 100}, "latency_ms": 20},
                {"status": "FAILED", "output": sample()},
            ]
        )
    )
    report = build_report(tmp_path)
    assert report["generation_attempts"] == 2
    assert report["failed_attempts"] == 1
    assert report["attempts_with_unknown_usage"] == 1
    assert report["attempts_without_provider_latency"] == 1
    assert report["known_usage"]["total_tokens"] == 100
    assert report["cost"] is None and report["semantic_score"] is None
    assert report["target_95_proven"] is False
    assert report["trials"][0]["chapter_count_matches_only"] is None
    (tmp_path / "short-candidate.json").write_text(
        json.dumps(
            [
                {"status": "FAILED", "output": {"mindmap": {"children": [123]}}},
            ]
        )
    )
    malformed = build_report(tmp_path)
    assert malformed["trials"][0]["measurements"] is None
    assert malformed["trials"][0]["metrics_error"] == "ValueError"
    assert malformed["target_95_proven"] is False
