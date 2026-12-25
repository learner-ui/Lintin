"""Prompt precedence for opt-in knowledge experiments, not production defaults."""

from collections.abc import Mapping
from types import MappingProxyType
from typing import Any

PLAN_VERSIONS = (
    ("editorial_plan_v26", "episode-chapter-outline-v26-narrative-stage-boundaries"),
    ("editorial_plan_v25", "episode-chapter-outline-v25-language-aware-interview-coverage"),
    ("editorial_plan_v24", "episode-chapter-outline-v24-long-form-topic-coverage"),
    ("editorial_plan_v23", "episode-chapter-outline-v23-substantive-topic-coverage"),
    ("evidence_excerpts", "episode-chapter-outline-v22-adaptive-density-audit"),
    ("editorial_plan_v20", "episode-chapter-outline-v20-ordered-editorial-audit"),
    ("editorial_plan_v19", "episode-chapter-outline-v19-narrative-coverage-audit"),
    ("editorial_plan_v18", "episode-chapter-outline-v18-narrative-arc-grouping"),
    ("editorial_plan_v17", "episode-chapter-outline-v17-editorial-support-ranges"),
    ("editorial_plan_v16", "episode-chapter-outline-v16-editorial-ledger"),
    ("editorial_plan_v15", "episode-chapter-outline-v15-editorial-decision-ledger"),
    ("editorial_plan_v14", "episode-chapter-outline-v14-editorial-boundaries"),
    ("source_evidence_v12", "episode-chapter-outline-v13-editorial-coverage"),
    ("source_evidence_v10", "episode-chapter-outline-v12-source-index-boundaries"),
    ("source_evidence_v9", "episode-chapter-outline-v11-ordered-source-boundaries"),
    ("source_evidence_v8", "episode-chapter-outline-v10-compact-source-ranges"),
    ("source_evidence_v7", "episode-chapter-outline-v9-deterministic-assembly"),
    ("source_evidence_v6", "episode-chapter-outline-v8-source-catalog"),
    ("source_evidence_v5", "episode-chapter-outline-v7-source-evidence-atomic-units"),
    ("source_evidence_v4", "episode-chapter-outline-v6-source-evidence-coverage"),
    ("source_evidence_v3", "episode-chapter-outline-v5-source-evidence-coverage"),
    ("source_evidence_v2", "episode-chapter-outline-v4-source-evidence-coverage"),
    ("source_evidence", "episode-chapter-outline-v3-source-evidence"),
    ("outline_first", "episode-chapter-outline-v2"),
)

EXPANSION_VERSIONS = (
    ("independent_story_selection", "episode-knowledge-v57-independent-story-selection"),
    ("ledger_aware_render_v1", "episode-knowledge-v56-ledger-aware-rendering"),
    ("editorial_field_coverage_v1", "episode-knowledge-v55-field-coverage-review"),
    ("editorial_fact_density_v2", "episode-knowledge-v54-balanced-fact-density"),
    ("editorial_fact_density_v1", "episode-knowledge-v53-fact-density-compression"),
    ("evidence_excerpts", "episode-knowledge-v52-complete-support-excerpts"),
    ("source_bounded_evidence", "episode-knowledge-v51-source-bounded-evidence"),
    ("output_token_evidence_v7", "episode-knowledge-v50-preflight-evidence-budget"),
    ("output_token_evidence_v6", "episode-knowledge-v49-editorial-support-evidence"),
    ("evidence_budget_v1", "episode-knowledge-v48-visible-evidence-budget"),
    ("output_token_evidence_v5", "episode-knowledge-v45-editorial-density"),
    ("output_token_evidence_v4", "episode-knowledge-v44-deterministic-evidence"),
    ("output_token_evidence_v3", "episode-knowledge-v43-compact-evidence-units"),
    ("output_token_evidence_v2", "episode-knowledge-v42-bounded-token-evidence"),
    ("output_token_evidence", "episode-knowledge-v41-token-evidence"),
    ("output_design", "episode-knowledge-v40-evidence-output-design"),
    ("complete_source_segments", "episode-knowledge-v39-complete-source-text"),
    ("source_evidence_v15", "episode-knowledge-v38-namespaced-topic-source-tokens"),
    ("source_evidence_v14", "episode-knowledge-v37-explicit-topic-allowlists"),
    ("source_evidence_v13", "episode-knowledge-v36-global-topic-windows"),
    ("source_evidence_v12", "episode-knowledge-v35-editorial-window-expansion"),
    ("source_evidence_v11", "episode-knowledge-v31-window-only-expansion"),
    ("source_evidence_v10", "episode-knowledge-v30-indexed-topic-windows"),
    ("source_evidence_v9", "episode-knowledge-v29-ordered-source-boundaries"),
    ("source_evidence_v8", "episode-knowledge-v28-compact-source-ranges"),
    ("source_evidence_v7", "episode-knowledge-v27-deterministic-assembly"),
    ("source_evidence_v6", "episode-knowledge-v26-source-catalog"),
    ("source_evidence_v5", "episode-knowledge-v25-source-evidence-atomic-units"),
    ("source_evidence_v4", "episode-knowledge-v24-source-evidence-coverage-schema"),
    ("source_evidence_v3", "episode-knowledge-v23-source-evidence-coverage-schema"),
    ("source_evidence_v2", "episode-knowledge-v22-source-evidence-coverage"),
    ("source_evidence", "episode-knowledge-v21-source-evidence"),
    ("outline_first", "episode-knowledge-v20-outline-first"),
)

# Candidate combinations are explicit so a renderer ablation cannot silently
# reuse a different planner. These are opt-in benchmark profiles only.
EDITORIAL_PROFILES: Mapping[str, Mapping[str, str]] = MappingProxyType({
    "short_zh": MappingProxyType({
        "planner": "episode-chapter-outline-v23-substantive-topic-coverage",
        "renderer": "episode-knowledge-v54-balanced-fact-density",
    }),
    "medium_zh": MappingProxyType({
        "planner": "episode-chapter-outline-v24-long-form-topic-coverage",
        "renderer": "episode-knowledge-v54-balanced-fact-density",
    }),
    "long_zh": MappingProxyType({
        "planner": "episode-chapter-outline-v26-narrative-stage-boundaries",
        "renderer": "episode-knowledge-v54-balanced-fact-density",
    }),
    "english_interview": MappingProxyType({
        "planner": "episode-chapter-outline-v25-language-aware-interview-coverage",
        "renderer": "episode-knowledge-v54-balanced-fact-density",
    }),
})


def editorial_profile(name: str) -> Mapping[str, str]:
    """Return one complete planner+renderer identity for an experiment."""

    try:
        return EDITORIAL_PROFILES[name]
    except KeyError as exc:
        raise ValueError(f"Unknown editorial profile: {name}") from exc


def select_experiment_versions(options: Mapping[str, Any]) -> tuple[str, str]:
    """Select after the runner validates and expands experiment dependencies."""

    def select(versions: tuple[tuple[str, str], ...], fallback: str) -> str:
        for flag, version in versions:
            enabled = (
                options.get(flag) is not None
                if flag == "complete_source_segments"
                else bool(options.get(flag))
            )
            if enabled:
                return version
        return fallback

    return (
        select(PLAN_VERSIONS, "episode-chapter-plan-v1"),
        select(EXPANSION_VERSIONS, "episode-knowledge-v19-locked-plan"),
    )
