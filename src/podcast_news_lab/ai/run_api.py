"""FastAPI read boundary for audited AI runs."""

from __future__ import annotations

from fastapi import APIRouter, Query

from podcast_news_lab.ai.provider_api import raise_ai_http_error
from podcast_news_lab.ai.run_service import AIRunService


def create_ai_run_router(runs: AIRunService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/ai/runs")
    def list_ai_runs(
        limit: int = Query(default=30, ge=1, le=200),
        episode_id: int | None = None,
    ) -> list[dict[str, object]]:
        return runs.list_runs(limit=limit, episode_id=episode_id)

    @router.get("/api/ai/runs/{run_id}")
    def get_ai_run(run_id: str) -> dict[str, object]:
        try:
            return runs.get_run(run_id)
        except Exception as exc:
            raise_ai_http_error(exc)

    return router
