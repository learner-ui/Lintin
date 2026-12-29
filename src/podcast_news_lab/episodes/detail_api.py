"""FastAPI boundary for episode detail read models."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, HTTPException

from podcast_news_lab.episodes.detail_service import EpisodeDetailService, EpisodeNotFoundError


def create_episode_detail_router(
    service: EpisodeDetailService,
    *,
    episode_dependencies: Sequence[Any] = (),
    unlocked_dependencies: Sequence[Any] = (),
) -> APIRouter:
    router = APIRouter()
    ep_deps = list(episode_dependencies)
    speaker_deps = [*ep_deps, *unlocked_dependencies]

    @router.get("/api/episodes/{episode_id:int}/speakers", dependencies=speaker_deps)
    def episode_speakers(episode_id: int) -> dict[str, object]:
        try:
            return service.speaker_names(episode_id)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    @router.get("/api/episodes/{episode_id:int}/related", dependencies=ep_deps)
    def episode_related(episode_id: int) -> list[dict[str, object]]:
        try:
            return service.related(episode_id)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    @router.get("/api/episodes/{episode_id:int}", dependencies=ep_deps)
    def episode_detail(episode_id: int, include_related: bool = True) -> dict[str, object]:
        try:
            return service.get(episode_id, include_related=include_related)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    return router
