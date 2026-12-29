"""FastAPI boundary for local podcast catalog and import actions."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request

from podcast_news_lab.accounts.api import viewer_is_member
from podcast_news_lab.api.schemas import ImportRequest
from podcast_news_lab.library.podcast_catalog_service import (
    PodcastCatalogNotFound,
    PodcastCatalogService,
    PodcastImportBadRequest,
)


def create_podcast_catalog_router(service: PodcastCatalogService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/podcasts")
    def podcasts(query: str = "") -> list[dict[str, Any]]:
        return service.list(query=query)

    @router.post("/api/podcasts/import")
    def import_podcast(request: ImportRequest, http_request: Request) -> dict[str, Any]:
        # The server cannot check details a browser read from YouTube, so a member's such
        # import stays private and never enters the shared catalog (anti-poisoning).
        visibility = (
            "private"
            if request.youtube is not None and viewer_is_member(http_request)
            else request.visibility
        )
        try:
            return service.import_podcast(
                url=request.url,
                limit=request.limit,
                podcast_id=request.podcast_id,
                visibility=visibility,
                youtube=request.youtube.model_dump() if request.youtube is not None else None,
            )
        except PodcastImportBadRequest as exc:
            raise HTTPException(400, str(exc)) from exc

    @router.post("/api/podcasts/refresh")
    def refresh_library_podcasts() -> dict[str, Any]:
        return service.refresh()

    @router.post("/api/podcasts/{podcast_id:int}/catalog-refresh")
    def refresh_podcast_catalog(podcast_id: int) -> dict[str, Any]:
        try:
            return service.refresh_catalog(podcast_id=podcast_id)
        except PodcastCatalogNotFound as exc:
            raise HTTPException(404, "Podcast not found") from exc

    return router
