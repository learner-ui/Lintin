"""Experiment dependency precedence must not silently dispatch an older prompt."""

import pytest

from podcast_news_lab.episodes.knowledge_experiment_versions import (
    EDITORIAL_PROFILES,
    EXPANSION_VERSIONS,
    PLAN_VERSIONS,
    editorial_profile,
    select_experiment_versions,
)
from podcast_news_lab.episodes.knowledge_planning import PlannedKnowledgeGeneration
from podcast_news_lab.prompt_registry import get_prompt


def test_editorial_profiles_lock_planner_and_renderer_together():
    assert set(EDITORIAL_PROFILES) == {"short_zh", "medium_zh", "long_zh", "english_interview"}
    assert editorial_profile("short_zh")["planner"] == (
        "episode-chapter-outline-v23-substantive-topic-coverage"
    )
    assert editorial_profile("medium_zh")["planner"] == (
        "episode-chapter-outline-v24-long-form-topic-coverage"
    )
    assert editorial_profile("long_zh")["planner"] == (
        "episode-chapter-outline-v26-narrative-stage-boundaries"
    )
    assert editorial_profile("english_interview")["planner"] == (
        "episode-chapter-outline-v25-language-aware-interview-coverage"
    )
    assert all(
        profile["renderer"] == "episode-knowledge-v54-balanced-fact-density"
        for profile in EDITORIAL_PROFILES.values()
    )


@pytest.mark.parametrize("stage,versions", [(0, PLAN_VERSIONS), (1, EXPANSION_VERSIONS)])
def test_each_priority_beats_all_older_enabled_candidates(stage, versions):
    for index, (_, expected) in enumerate(versions):
        options = {flag: True for flag, _ in versions[index:]}
        selected = select_experiment_versions(options)[stage]
        assert selected == expected
        task = "episode.knowledge.plan" if stage == 0 else "episode.knowledge"
        assert get_prompt(task, selected).version == expected


def test_complete_source_presence_not_truthiness_controls_override():
    assert select_experiment_versions({"complete_source_segments": []})[1] == (
        "episode-knowledge-v39-complete-source-text"
    )
    assert select_experiment_versions({"complete_source_segments": None}) == (
        "episode-chapter-plan-v1", "episode-knowledge-v19-locked-plan"
    )


@pytest.mark.parametrize(
    "options,plan,expansion",
    [
        ({}, "episode-chapter-plan-v1", "episode-knowledge-v19-locked-plan"),
        (
            {"source_evidence_v15": True},
            "episode-chapter-outline-v13-editorial-coverage",
            "episode-knowledge-v38-namespaced-topic-source-tokens",
        ),
        (
            {"output_token_evidence_v5": True},
            "episode-chapter-outline-v14-editorial-boundaries",
            "episode-knowledge-v45-editorial-density",
        ),
        (
            {"output_token_evidence_v5": True, "editorial_plan_v15": True},
            "episode-chapter-outline-v15-editorial-decision-ledger",
            "episode-knowledge-v45-editorial-density",
        ),
        (
            {"output_token_evidence_v5": True, "editorial_plan_v16": True},
            "episode-chapter-outline-v16-editorial-ledger",
            "episode-knowledge-v45-editorial-density",
        ),
        (
            {"output_token_evidence_v6": True, "editorial_plan_v17": True},
            "episode-chapter-outline-v17-editorial-support-ranges",
            "episode-knowledge-v49-editorial-support-evidence",
        ),
        (
            {"output_token_evidence_v6": True, "editorial_plan_v18": True},
            "episode-chapter-outline-v18-narrative-arc-grouping",
            "episode-knowledge-v49-editorial-support-evidence",
        ),
        (
            {"output_token_evidence_v6": True, "editorial_plan_v19": True},
            "episode-chapter-outline-v19-narrative-coverage-audit",
            "episode-knowledge-v49-editorial-support-evidence",
        ),
        (
            {"output_token_evidence_v7": True},
            "episode-chapter-outline-v17-editorial-support-ranges",
            "episode-knowledge-v50-preflight-evidence-budget",
        ),
        (
            {"output_token_evidence_v7": True, "source_bounded_evidence": True,
             "editorial_plan_v20": True},
            "episode-chapter-outline-v20-ordered-editorial-audit",
            "episode-knowledge-v51-source-bounded-evidence",
        ),
        (
            {"output_token_evidence_v7": True, "source_bounded_evidence": True,
             "editorial_plan_v20": True, "evidence_excerpts": True},
            "episode-chapter-outline-v22-adaptive-density-audit",
            "episode-knowledge-v52-complete-support-excerpts",
        ),
        (
            {"output_token_evidence_v6": True, "editorial_plan_v20": True},
            "episode-chapter-outline-v20-ordered-editorial-audit",
            "episode-knowledge-v49-editorial-support-evidence",
        ),
    ],
)
def test_runner_expands_dependencies_before_version_selection(options, plan, expansion):
    if (
        options.get("output_token_evidence_v5")
        or options.get("output_token_evidence_v6")
        or options.get("output_token_evidence_v7")
    ):
        options = {**options, "source_evidence_v15": True, "complete_source_segments": []}
    runner = PlannedKnowledgeGeneration(lambda **_: {}, "source", **options)
    assert select_experiment_versions(vars(runner)) == (plan, expansion)


def test_editorial_candidate_conflicts_still_fail_before_provider_call():
    with pytest.raises(ValueError, match="cannot be combined"):
        PlannedKnowledgeGeneration(
            lambda **_: pytest.fail("No provider call allowed"),
            "source",
            source_evidence_v15=True,
            complete_source_segments=[],
            output_token_evidence_v5=True,
            editorial_plan_v15=True,
            editorial_plan_v16=True,
        )
