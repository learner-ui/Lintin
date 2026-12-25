"""FastAPI boundary for legacy library search projections."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query

from podcast_news_lab.search.legacy_service import LegacySearchService


def create_legacy_search_router(service: LegacySearchService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/search/transcripts")
    def transcript_search(
        query: str = Query(min_length=2, max_length=200),
        episode_id: int | None = None,
        limit: int = Query(default=30, ge=1, le=100),
    ) -> list[dict[str, Any]]:
        return service.transcripts(query=query, episode_id=episode_id, limit=limit)

    @router.get("/api/search")
    def global_search(
        query: str = Query(min_length=1, max_length=200),
        limit: int = Query(default=24, ge=1, le=100),
    ) -> dict[str, Any]:
        return service.global_search(query=query, limit=limit)

    return router
