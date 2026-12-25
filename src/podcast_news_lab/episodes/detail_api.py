"""FastAPI boundary for episode detail read models."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from podcast_news_lab.episodes.detail_service import EpisodeDetailService, EpisodeNotFoundError


def create_episode_detail_router(service: EpisodeDetailService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/episodes/{episode_id}/speakers")
    def episode_speakers(episode_id: int) -> dict[str, object]:
        try:
            return service.speaker_names(episode_id)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    @router.get("/api/episodes/{episode_id}/related")
    def episode_related(episode_id: int) -> list[dict[str, object]]:
        try:
            return service.related(episode_id)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    @router.get("/api/episodes/{episode_id}")
    def episode_detail(episode_id: int, include_related: bool = True) -> dict[str, object]:
        try:
            return service.get(episode_id, include_related=include_related)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    return router
