"""FastAPI boundary for transcript highlights."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query

from podcast_news_lab.api.schemas import HighlightCreate
from podcast_news_lab.library.highlight_service import (
    HighlightBadRequest,
    HighlightNotFound,
    HighlightService,
)


def create_highlight_router(service: HighlightService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/highlights")
    def create_highlight(request: HighlightCreate) -> dict[str, Any]:
        try:
            return service.create(
                episode_id=request.episode_id,
                start_seconds=request.start_seconds,
                end_seconds=request.end_seconds,
                selected_text=request.selected_text,
                note=request.note,
            )
        except HTTPException:
            raise
        except HighlightBadRequest as exc:
            raise HTTPException(400, str(exc)) from exc

    @router.get("/api/highlights")
    def list_highlights(limit: int = Query(default=100, ge=1, le=500)) -> list[dict[str, Any]]:
        return service.list(limit=limit)

    @router.delete("/api/highlights/{highlight_id:int}")
    def delete_highlight(highlight_id: int) -> dict[str, Any]:
        try:
            return service.delete(highlight_id)
        except HighlightNotFound as exc:
            raise HTTPException(404, "Highlight not found") from exc

    return router
