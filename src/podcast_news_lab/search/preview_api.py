"""FastAPI boundary for the enlarged view of a search result."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException

from podcast_news_lab.search.preview_service import SearchPreviewNotFound, SearchPreviewService


def create_search_preview_router(service: SearchPreviewService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/search/preview/{kind}/{item_id:int}")
    def search_preview(kind: Literal["episode", "podcast"], item_id: int) -> dict[str, Any]:
        try:
            return service.preview(kind, item_id)
        except SearchPreviewNotFound as exc:
            raise HTTPException(404, str(exc)) from exc

    return router
