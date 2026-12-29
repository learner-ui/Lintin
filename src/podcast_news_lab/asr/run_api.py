from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, status

from podcast_news_lab.asr.run_store import ASREpisodeNotFound, ASRRunStore


def create_asr_run_router(store: ASRRunStore) -> APIRouter:
    """Expose read-only, redacted ASR attempt history for one episode."""
    router = APIRouter(tags=["asr-runs"])

    @router.get("/api/episodes/{episode_id:int}/asr-runs")
    def list_episode_runs(
        episode_id: int,
        limit: int = Query(default=20, ge=1, le=100),
    ) -> list[dict[str, Any]]:
        try:
            return store.list_episode_runs(episode_id, limit=limit)
        except ASREpisodeNotFound as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Episode not found") from exc

    return router
