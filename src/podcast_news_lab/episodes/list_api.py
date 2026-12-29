"""FastAPI boundary for episode list projections and inbox actions."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, HTTPException, Query

from podcast_news_lab.episodes.list_service import EpisodeListService


def create_episode_list_router(
    service: EpisodeListService,
    *,
    episode_dependencies: Sequence[Any] = (),
) -> APIRouter:
    router = APIRouter()
    ep_deps = list(episode_dependencies)

    @router.get("/api/episodes")
    def episodes(
        podcast_id: int | None = None,
        query: str = "",
        list_name: str | None = None,
        state: str = Query(
            default="all",
            pattern=(
                "^(all|inbox|updates|starred|completed|read|process|history|imports|uploads|"
                "queued|unplayed)$"
            ),
        ),
        sort: str = Query(default="newest", pattern="^(newest|oldest|title)$"),
        limit: int = Query(default=100, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
        scope: str = Query(default="library", pattern="^(library|catalog)$"),
    ) -> list[dict[str, Any]]:
        if scope == "catalog" and (podcast_id is None or state != "all" or list_name is not None):
            raise HTTPException(
                422, "Podcast catalog scope requires podcast_id and all-state listing"
            )
        return service.list(
            podcast_id=podcast_id,
            query=query,
            list_name=list_name,
            state=state,
            sort=sort,
            limit=limit,
            offset=offset,
            scope=scope,
        )

    @router.post("/api/episodes/inbox/dismiss")
    def dismiss_episode_inbox() -> dict[str, int]:
        return service.dismiss_inbox()

    @router.delete("/api/episodes/{episode_id:int}/library", dependencies=ep_deps)
    def remove_episode_from_library(episode_id: int) -> dict[str, bool]:
        try:
            return service.remove_from_library(episode_id)
        except LookupError as error:
            raise HTTPException(status_code=404, detail="Episode not found") from error

    return router
