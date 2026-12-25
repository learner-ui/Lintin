from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Protocol


class RetrievalMode(StrEnum):
    EPISODE = "EPISODE"
    LIBRARY = "LIBRARY"
    DISCOVER = "DISCOVER"


@dataclass(frozen=True)
class RetrievalQuery:
    text: str
    corpus_slug: str = "library"
    mode: RetrievalMode = RetrievalMode.LIBRARY
    episode_id: int | None = None
    limit: int = 15
    candidate_limit: int = 50

    def __post_init__(self) -> None:
        if len(self.text.strip()) < 2:
            raise ValueError("query must contain at least two characters")
        if not self.corpus_slug.strip():
            raise ValueError("corpus_slug must not be empty")
        if not 1 <= self.limit <= 20:
            raise ValueError("limit must be between 1 and 20")
        if not self.limit <= self.candidate_limit <= 100:
            raise ValueError("candidate_limit must be between limit and 100")
        if self.mode is RetrievalMode.EPISODE and self.episode_id is None:
            raise ValueError("episode retrieval requires episode_id")


@dataclass(frozen=True)
class TranscriptCandidate:
    chunk_id: int
    episode_id: int
    podcast_id: int
    podcast_title: str
    episode_title: str
    start_seconds: float
    end_seconds: float
    text: str
    source_layer: str
    podcast_image_url: str | None = None
    speaker: str | None = None
    lexical_score: float | None = None
    semantic_score: float | None = None
    rerank_score: float | None = None
    final_score: float = 0.0

    @property
    def identity(self) -> tuple[int, int]:
        return self.episode_id, self.chunk_id


@dataclass(frozen=True)
class RetrievalResult:
    run_id: str
    query: RetrievalQuery
    normalized_query: str
    candidates: tuple[TranscriptCandidate, ...]
    sources: tuple[TranscriptCandidate, ...]
    retrieval_mode: str
    semantic_ran: bool
    reranker_ran: bool


class CandidateRetriever(Protocol):
    def retrieve(
        self,
        query: RetrievalQuery,
        normalized_query: str,
    ) -> list[TranscriptCandidate]: ...


class CandidateReranker(Protocol):
    def rerank(
        self,
        query: RetrievalQuery,
        candidates: list[TranscriptCandidate],
    ) -> list[TranscriptCandidate]: ...


class RetrievalAuditStore(Protocol):
    def start_run(
        self,
        query: RetrievalQuery,
        normalized_query: str,
        *,
        retrieval_mode: str,
        semantic_ran: bool,
        reranker_ran: bool,
    ) -> str: ...

    def complete_run(
        self,
        run_id: str,
        candidates: list[TranscriptCandidate],
        sources: list[TranscriptCandidate],
        *,
        latency_ms: int,
    ) -> None: ...

    def fail_run(self, run_id: str, error_message: str, *, latency_ms: int) -> None: ...
