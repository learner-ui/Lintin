"""FastAPI boundary for Apple podcast directory search."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query

from podcast_news_lab.discovery.apple_directory import AppleDirectoryError
from podcast_news_lab.library.apple_search_service import AppleSearchService


def create_apple_search_router(service: AppleSearchService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/apple/search")
    def apple_search(
        query: str = Query(min_length=2, max_length=100),
        country: str = Query(default="cn", min_length=2, max_length=2),
        limit: int = Query(default=20, ge=1, le=50),
    ) -> list[dict[str, Any]]:
        try:
            return service.search_podcasts(query=query, country=country, limit=limit)
        except AppleDirectoryError as exc:
            raise HTTPException(502, f"Apple search failed: {exc}") from exc

    @router.get("/api/apple/content-search")
    def apple_content_search(
        query: str = Query(min_length=1, max_length=100),
        country: str = Query(default="cn", min_length=2, max_length=2),
        podcast_limit: int = Query(default=30, ge=1, le=50),
        episode_limit: int = Query(default=100, ge=1, le=100),
        expand: bool = Query(default=False),
    ) -> dict[str, Any]:
        try:
            return service.search_content(
                query=query,
                country=country,
                podcast_limit=podcast_limit,
                episode_limit=episode_limit,
                expand=expand,
            )
        except AppleDirectoryError as exc:
            raise HTTPException(502, f"Apple search failed: {exc}") from exc

    return router
