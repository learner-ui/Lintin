from __future__ import annotations

from statistics import fmean
from typing import Any, Literal

from pydantic import BaseModel, Field, model_validator

from podcast_news_lab.db import Database
from podcast_news_lab.search.contracts import RetrievalMode, RetrievalQuery
from podcast_news_lab.search.pipeline import HybridRetrievalPipeline
from podcast_news_lab.search.sqlite_store import SQLiteSearchStore


class RetrievalBenchmarkCase(BaseModel):
    case_id: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]*$")
    question: str = Field(min_length=2, max_length=500)
    corpus_slug: str = Field(default="library", min_length=1, max_length=80)
    episode_id: int | None = Field(default=None, ge=1)
    expected_episode_ids: list[int] = Field(default_factory=list)
    forbidden_episode_ids: list[int] = Field(default_factory=list)
    required_source_terms: list[str] = Field(default_factory=list)
    expect_no_sources: bool = False
    limit: int = Field(default=15, ge=1, le=20)
    candidate_limit: int = Field(default=50, ge=1, le=100)

    @model_validator(mode="after")
    def validate_expectations(self) -> RetrievalBenchmarkCase:
        if self.expect_no_sources and (
            self.expected_episode_ids or self.required_source_terms
        ):
            raise ValueError("zero-source cases cannot require episodes or source terms")
        overlap = set(self.expected_episode_ids).intersection(self.forbidden_episode_ids)
        if overlap:
            raise ValueError("an episode cannot be both expected and forbidden")
        if not self.expect_no_sources and not (
            self.expected_episode_ids or self.required_source_terms
        ):
            raise ValueError("a case needs at least one positive expectation")
        return self


class RetrievalBenchmarkSuite(BaseModel):
    schema_version: Literal["retrieval-benchmark-suite-v1"]
    name: str = Field(min_length=1)
    cases: list[RetrievalBenchmarkCase] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_unique_case_ids(self) -> RetrievalBenchmarkSuite:
        case_ids = [case.case_id for case in self.cases]
        if len(case_ids) != len(set(case_ids)):
            raise ValueError("case_id values must be unique")
        return self


def run_retrieval_benchmark(
    database: Database,
    suite: RetrievalBenchmarkSuite,
) -> dict[str, Any]:
    store = SQLiteSearchStore(database)
    pipeline = HybridRetrievalPipeline(lexical_retriever=store, audit_store=store)
    reports = []
    for case in suite.cases:
        mode = (
            RetrievalMode.EPISODE
            if case.episode_id is not None
            else RetrievalMode.DISCOVER
            if case.corpus_slug == "public"
            else RetrievalMode.LIBRARY
        )
        result = pipeline.retrieve(
            RetrievalQuery(
                text=case.question,
                corpus_slug=case.corpus_slug,
                mode=mode,
                episode_id=case.episode_id,
                limit=case.limit,
                candidate_limit=case.candidate_limit,
            )
        )
        candidate_episode_ids = {item.episode_id for item in result.candidates}
        source_episode_ids = [item.episode_id for item in result.sources]
        source_text = "\n".join(item.text for item in result.sources).casefold()
        expected = set(case.expected_episode_ids)
        forbidden = set(case.forbidden_episode_ids)
        candidate_recall = (
            len(expected.intersection(candidate_episode_ids)) / len(expected)
            if expected
            else None
        )
        source_precision = (
            sum(episode_id in expected for episode_id in source_episode_ids)
            / len(source_episode_ids)
            if expected and source_episode_ids
            else 0.0
            if expected
            else None
        )
        source_expected_recall = (
            len(expected.intersection(source_episode_ids)) / len(expected)
            if expected
            else None
        )
        required_term_coverage = (
            sum(term.casefold() in source_text for term in case.required_source_terms)
            / len(case.required_source_terms)
            if case.required_source_terms
            else None
        )
        zero_evidence_behavior = (
            not result.sources if case.expect_no_sources else None
        )
        forbidden_source_count = sum(
            episode_id in forbidden for episode_id in source_episode_ids
        )
        passed = (
            (candidate_recall in {None, 1.0})
            and (source_expected_recall in {None, 1.0})
            and (required_term_coverage in {None, 1.0})
            and forbidden_source_count == 0
            and zero_evidence_behavior in {None, True}
        )
        reports.append(
            {
                "case_id": case.case_id,
                "run_id": result.run_id,
                "passed": passed,
                "candidate_count": len(result.candidates),
                "source_count": len(result.sources),
                "candidate_recall": candidate_recall,
                "source_precision": source_precision,
                "source_expected_recall": source_expected_recall,
                "required_term_coverage": required_term_coverage,
                "zero_evidence_behavior": zero_evidence_behavior,
                "forbidden_source_count": forbidden_source_count,
                "episode_diversity": (
                    len(set(source_episode_ids)) / len(source_episode_ids)
                    if source_episode_ids
                    else 0.0
                ),
                "source_episode_ids": source_episode_ids,
            }
        )

    return {
        "schema_version": "retrieval-benchmark-report-v1",
        "suite": suite.name,
        "case_count": len(reports),
        "passed": all(report["passed"] for report in reports),
        "metrics": {
            "candidate_recall": _average(reports, "candidate_recall"),
            "source_precision": _average(reports, "source_precision"),
            "source_expected_recall": _average(reports, "source_expected_recall"),
            "required_term_coverage": _average(reports, "required_term_coverage"),
            "zero_evidence_pass_rate": _average_boolean(
                reports, "zero_evidence_behavior"
            ),
            "episode_diversity": _average(reports, "episode_diversity"),
        },
        "cases": reports,
    }


def _average(reports: list[dict[str, Any]], key: str) -> float | None:
    values = [float(report[key]) for report in reports if report[key] is not None]
    return round(fmean(values), 4) if values else None


def _average_boolean(reports: list[dict[str, Any]], key: str) -> float | None:
    values = [bool(report[key]) for report in reports if report[key] is not None]
    return round(sum(values) / len(values), 4) if values else None
