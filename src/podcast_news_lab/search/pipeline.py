from __future__ import annotations

import re
import time
from dataclasses import replace

from podcast_news_lab.search.contracts import (
    CandidateReranker,
    CandidateRetriever,
    RetrievalAuditStore,
    RetrievalQuery,
    RetrievalResult,
    TranscriptCandidate,
)


def normalize_query(value: str) -> str:
    return " ".join(value.strip().split())


def _merge_ranked_candidates(
    lexical: list[TranscriptCandidate],
    semantic: list[TranscriptCandidate],
) -> list[TranscriptCandidate]:
    merged: dict[tuple[int, int], TranscriptCandidate] = {}
    reciprocal_scores: dict[tuple[int, int], float] = {}
    rank_constant = 60

    for rank, candidate in enumerate(lexical, start=1):
        merged[candidate.identity] = candidate
        reciprocal_scores[candidate.identity] = reciprocal_scores.get(candidate.identity, 0.0) + (
            1.0 / (rank_constant + rank)
        )

    for rank, candidate in enumerate(semantic, start=1):
        existing = merged.get(candidate.identity)
        if existing is None:
            merged[candidate.identity] = candidate
        else:
            merged[candidate.identity] = replace(
                existing,
                semantic_score=candidate.semantic_score,
            )
        reciprocal_scores[candidate.identity] = reciprocal_scores.get(candidate.identity, 0.0) + (
            1.0 / (rank_constant + rank)
        )

    ranked = [
        replace(candidate, final_score=reciprocal_scores[candidate.identity])
        for candidate in merged.values()
    ]
    ranked.sort(
        key=lambda item: (
            -item.final_score,
            -(item.rerank_score or float("-inf")),
            item.episode_id,
            item.start_seconds,
        )
    )
    return ranked


class DiversitySelector:
    def __init__(self, *, per_episode: int = 2, per_podcast: int = 3) -> None:
        self.per_episode = per_episode
        self.per_podcast = per_podcast

    def select(
        self,
        candidates: list[TranscriptCandidate],
        limit: int,
    ) -> list[TranscriptCandidate]:
        selected: list[TranscriptCandidate] = []
        episode_counts: dict[int, int] = {}
        podcast_counts: dict[int, int] = {}
        for candidate in candidates:
            if episode_counts.get(candidate.episode_id, 0) >= self.per_episode:
                continue
            if podcast_counts.get(candidate.podcast_id, 0) >= self.per_podcast:
                continue
            selected.append(candidate)
            episode_counts[candidate.episode_id] = episode_counts.get(candidate.episode_id, 0) + 1
            podcast_counts[candidate.podcast_id] = podcast_counts.get(candidate.podcast_id, 0) + 1
            if len(selected) >= limit:
                break
        return selected


class HybridRetrievalPipeline:
    def __init__(
        self,
        *,
        lexical_retriever: CandidateRetriever,
        audit_store: RetrievalAuditStore,
        semantic_retriever: CandidateRetriever | None = None,
        reranker: CandidateReranker | None = None,
        selector: DiversitySelector | None = None,
    ) -> None:
        self.lexical_retriever = lexical_retriever
        self.semantic_retriever = semantic_retriever
        self.reranker = reranker
        self.audit_store = audit_store
        self.selector = selector or DiversitySelector()

    def retrieve(self, query: RetrievalQuery) -> RetrievalResult:
        normalized = normalize_query(query.text)
        semantic_ran = self.semantic_retriever is not None
        reranker_ran = self.reranker is not None
        retrieval_mode = "FTS_RRF" if not semantic_ran else "HYBRID_RRF"
        started = time.monotonic()
        run_id = self.audit_store.start_run(
            query,
            normalized,
            retrieval_mode=retrieval_mode,
            semantic_ran=semantic_ran,
            reranker_ran=reranker_ran,
        )
        try:
            lexical = self.lexical_retriever.retrieve(query, normalized)
            semantic = (
                self.semantic_retriever.retrieve(query, normalized)
                if self.semantic_retriever is not None
                else []
            )
            candidates = _merge_ranked_candidates(lexical, semantic)
            if self.reranker is not None:
                candidates = self.reranker.rerank(query, candidates)
            candidates = candidates[: query.candidate_limit]
            sources = self.selector.select(candidates, query.limit)
            latency_ms = round((time.monotonic() - started) * 1000)
            self.audit_store.complete_run(
                run_id,
                candidates,
                sources,
                latency_ms=latency_ms,
            )
        except Exception as exc:
            latency_ms = round((time.monotonic() - started) * 1000)
            self.audit_store.fail_run(run_id, str(exc), latency_ms=latency_ms)
            raise
        return RetrievalResult(
            run_id=run_id,
            query=query,
            normalized_query=normalized,
            candidates=tuple(candidates),
            sources=tuple(sources),
            retrieval_mode=retrieval_mode,
            semantic_ran=semantic_ran,
            reranker_ran=reranker_ran,
        )


def query_terms(value: str, *, limit: int = 32) -> list[str]:
    normalized = normalize_query(value)
    for marker in (
        "播客数据库里",
        "播客数据库",
        "提到了什么",
        "里说了什么",
        "说了什么",
        "讲了什么",
        "谈了什么",
        "这期节目",
        "这个播客",
        "应该如何",
        "我怎样才能",
        "我如何才能",
        "更高效地",
        "怎样",
        "主要讲了",
        "为什么",
        "是什么",
        "有哪些",
        "怎么样",
        "怎么做",
        "如何",
        "应该",
        "请问",
        "关于",
        "需要",
        "多久",
        "内容",
        "节目",
        "播客",
    ):
        normalized = normalized.replace(marker, "")
    normalized = normalize_query(normalized)
    terms: list[str] = []
    terms.extend(re.findall(r"[A-Za-z0-9][A-Za-z0-9.+:%-]{1,40}", normalized))
    for run in re.findall(r"[\u4e00-\u9fff]{2,}", normalized):
        if len(run) >= 3:
            terms.append(run)
        # Three-character fragments are too common in Chinese transcripts and
        # made the FTS OR query prefer unrelated news. Four-character windows
        # retain enough recall while keeping the match discriminative.
        for size in (4,):
            if len(run) < size:
                continue
            terms.extend(run[index : index + size] for index in range(len(run) - size + 1))
    return list(dict.fromkeys(term.casefold() for term in terms if term.strip()))[:limit]
