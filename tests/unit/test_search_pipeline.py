from __future__ import annotations

from dataclasses import replace

import pytest

from podcast_news_lab.search.contracts import (
    RetrievalMode,
    RetrievalQuery,
    TranscriptCandidate,
)
from podcast_news_lab.search.pipeline import HybridRetrievalPipeline, query_terms


def _candidate(
    chunk_id: int,
    *,
    episode_id: int,
    podcast_id: int,
    lexical_score: float | None = None,
    semantic_score: float | None = None,
) -> TranscriptCandidate:
    return TranscriptCandidate(
        chunk_id=chunk_id,
        episode_id=episode_id,
        podcast_id=podcast_id,
        podcast_title=f"Podcast {podcast_id}",
        episode_title=f"Episode {episode_id}",
        start_seconds=float(chunk_id),
        end_seconds=float(chunk_id + 10),
        text=f"Evidence {chunk_id}",
        source_layer="corrected",
        lexical_score=lexical_score,
        semantic_score=semantic_score,
    )


class FakeRetriever:
    def __init__(
        self,
        candidates: list[TranscriptCandidate],
        error: Exception | None = None,
    ) -> None:
        self.candidates = candidates
        self.error = error

    def retrieve(self, query, normalized_query):  # noqa: ANN001, ANN201
        assert normalized_query == "how to learn ai"
        assert query.corpus_slug == "library"
        if self.error is not None:
            raise self.error
        return list(self.candidates)


class FakeAuditStore:
    def __init__(self) -> None:
        self.completed = None
        self.failed = None

    def start_run(self, query, normalized_query, **metadata):  # noqa: ANN001, ANN201
        self.started = (query, normalized_query, metadata)
        return "retrieval-run"

    def complete_run(self, run_id, candidates, sources, *, latency_ms):  # noqa: ANN001, ANN201
        self.completed = (run_id, candidates, sources, latency_ms)

    def fail_run(self, run_id, error_message, *, latency_ms):  # noqa: ANN001, ANN201
        self.failed = (run_id, error_message, latency_ms)


def test_hybrid_pipeline_keeps_original_candidates_and_applies_diversity() -> None:
    lexical = [
        _candidate(1, episode_id=1, podcast_id=1, lexical_score=0.9),
        _candidate(2, episode_id=1, podcast_id=1, lexical_score=0.8),
        _candidate(3, episode_id=1, podcast_id=1, lexical_score=0.7),
        _candidate(4, episode_id=2, podcast_id=1, lexical_score=0.6),
        _candidate(5, episode_id=3, podcast_id=2, lexical_score=0.5),
    ]
    semantic = [
        replace(lexical[4], semantic_score=0.99),
        replace(lexical[0], semantic_score=0.95),
    ]
    audit = FakeAuditStore()
    pipeline = HybridRetrievalPipeline(
        lexical_retriever=FakeRetriever(lexical),
        semantic_retriever=FakeRetriever(semantic),
        audit_store=audit,
    )

    result = pipeline.retrieve(
        RetrievalQuery(
            text="  how   to learn ai  ",
            corpus_slug="library",
            mode=RetrievalMode.LIBRARY,
            limit=4,
            candidate_limit=5,
        )
    )

    assert result.run_id == "retrieval-run"
    assert result.retrieval_mode == "HYBRID_RRF"
    assert len(result.candidates) == 5
    assert len(result.sources) == 4
    assert sum(source.episode_id == 1 for source in result.sources) == 2
    assert sum(source.podcast_id == 1 for source in result.sources) == 3
    assert any(source.episode_id == 3 for source in result.sources)
    assert audit.completed is not None
    assert audit.failed is None


def test_pipeline_persists_failed_retrieval_run() -> None:
    audit = FakeAuditStore()
    pipeline = HybridRetrievalPipeline(
        lexical_retriever=FakeRetriever([], error=RuntimeError("index unavailable")),
        audit_store=audit,
    )

    with pytest.raises(RuntimeError, match="index unavailable"):
        pipeline.retrieve(
            RetrievalQuery(
                text="how to learn ai",
                corpus_slug="library",
                mode=RetrievalMode.LIBRARY,
            )
        )

    assert audit.completed is None
    assert audit.failed is not None
    assert audit.failed[0] == "retrieval-run"
    assert audit.failed[1] == "index unavailable"


def test_query_terms_remove_question_scaffolding_without_dropping_topic() -> None:
    terms = query_terms("人工智能应该如何学习？")

    assert "人工智能" in terms
    assert all("应该" not in term for term in terms)
    assert all("如何" not in term for term in terms)


def test_query_terms_keep_numeric_topic_and_bridge_question_fillers() -> None:
    terms = query_terms("12306 预约购票最长需要等待多久？")

    assert "12306" in terms
    assert "预约购票" in terms
    assert "最长等待" in terms


def test_query_terms_drop_corpus_and_answer_scaffolding() -> None:
    terms = query_terms("量子海豚在木星播客数据库里说了什么？")

    assert "量子海豚在木星" in terms
    assert all("数据库" not in term for term in terms)
    assert all("说了什么" not in term for term in terms)


def test_query_terms_remove_conversational_prefix_and_low_signal_fragments() -> None:
    terms = query_terms("我怎样才能更高效地学习人工智能？")

    assert "学习人工智能" in terms
    assert "人工智能" in terms
    chinese_terms = [term for term in terms if any("\u4e00" <= char <= "\u9fff" for char in term)]
    assert all(len(term) != 3 for term in chinese_terms)
