"""FastAPI boundary for processing-job read models."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, HTTPException, Query

from podcast_news_lab.jobs.query_service import (
    EpisodeNotFoundError,
    JobNotFoundError,
    JobQueryService,
)


def create_jobs_router(
    service: JobQueryService,
    *,
    episode_dependencies: Sequence[Any] = (),
) -> APIRouter:
    router = APIRouter()
    ep_deps = list(episode_dependencies)

    @router.get("/api/jobs")
    def list_jobs(limit: int = Query(default=50, ge=1, le=200)) -> list[dict[str, Any]]:
        return service.list_jobs(limit=limit)

    @router.get("/api/jobs/{job_id}")
    def job_detail(job_id: str) -> dict[str, Any]:
        try:
            return service.detail(job_id)
        except JobNotFoundError as exc:
            raise HTTPException(404, "Processing job not found") from exc

    @router.get("/api/episodes/{episode_id:int}/processing", dependencies=ep_deps)
    def episode_processing(episode_id: int) -> dict[str, Any] | None:
        try:
            return service.episode_processing(episode_id)
        except EpisodeNotFoundError as exc:
            raise HTTPException(404, "Episode not found") from exc

    return router
