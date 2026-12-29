"""FastAPI boundary for podcast detail and user state."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from podcast_news_lab.api.schemas import PodcastStateUpdate
from podcast_news_lab.library.podcast_service import PodcastNotFound, PodcastService


def create_podcast_router(service: PodcastService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/podcasts/{podcast_id:int}")
    def podcast_detail(podcast_id: int) -> dict[str, Any]:
        try:
            return service.detail(podcast_id)
        except PodcastNotFound as exc:
            raise HTTPException(404, "Podcast not found") from exc

    @router.put("/api/podcasts/{podcast_id:int}/state")
    def update_podcast_state(
        podcast_id: int, update: PodcastStateUpdate
    ) -> dict[str, Any]:
        try:
            return service.update_state(
                podcast_id,
                starred=update.starred,
                notifications_enabled=update.notifications_enabled,
                following=update.following,
            )
        except PodcastNotFound as exc:
            raise HTTPException(404, "Podcast not found") from exc

    return router
