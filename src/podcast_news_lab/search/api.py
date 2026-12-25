from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from podcast_news_lab.db import Database
from podcast_news_lab.search.contracts import RetrievalMode, RetrievalQuery, TranscriptCandidate
from podcast_news_lab.search.pipeline import HybridRetrievalPipeline
from podcast_news_lab.search.sqlite_store import SQLiteSearchStore


class SearchRetrieveRequest(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    corpus_slug: str = Field(default="library", min_length=1, max_length=80)
    episode_id: int | None = Field(default=None, ge=1)
    limit: int = Field(default=15, ge=1, le=20)
    candidate_limit: int = Field(default=50, ge=1, le=100)


def _source_payload(candidate: TranscriptCandidate) -> dict[str, object]:
    return {
        "chunk_id": candidate.chunk_id,
        "episode_id": candidate.episode_id,
        "podcast_id": candidate.podcast_id,
        "podcast_title": candidate.podcast_title,
        "podcast_image_url": candidate.podcast_image_url,
        "episode_title": candidate.episode_title,
        "start_seconds": candidate.start_seconds,
        "end_seconds": candidate.end_seconds,
        "speaker": candidate.speaker,
        "text": candidate.text,
        "source_layer": candidate.source_layer,
        "scores": {
            "lexical": candidate.lexical_score,
            "semantic": candidate.semantic_score,
            "rerank": candidate.rerank_score,
            "final": candidate.final_score,
        },
    }


def create_search_router(database: Database) -> APIRouter:
    router = APIRouter(prefix="/api/search", tags=["podcast-search"])
    store = SQLiteSearchStore(database)
    pipeline = HybridRetrievalPipeline(lexical_retriever=store, audit_store=store)

    @router.get("/corpora")
    def list_corpora() -> list[dict[str, object]]:
        return store.corpus_stats()

    @router.post("/retrieve")
    def retrieve(request: SearchRetrieveRequest) -> dict[str, object]:
        mode = (
            RetrievalMode.EPISODE
            if request.episode_id is not None
            else RetrievalMode.DISCOVER
            if request.corpus_slug == "public"
            else RetrievalMode.LIBRARY
        )
        try:
            result = pipeline.retrieve(
                RetrievalQuery(
                    text=request.question,
                    corpus_slug=request.corpus_slug,
                    mode=mode,
                    episode_id=request.episode_id,
                    limit=request.limit,
                    candidate_limit=request.candidate_limit,
                )
            )
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        return {
            "run_id": result.run_id,
            "question": result.query.text,
            "normalized_question": result.normalized_query,
            "corpus_slug": result.query.corpus_slug,
            "mode": result.query.mode.value,
            "retrieval": {
                "method": result.retrieval_mode,
                "semantic_ran": result.semantic_ran,
                "reranker_ran": result.reranker_ran,
            },
            "original_sources": [_source_payload(item) for item in result.candidates],
            "sources": [_source_payload(item) for item in result.sources],
        }

    return router
