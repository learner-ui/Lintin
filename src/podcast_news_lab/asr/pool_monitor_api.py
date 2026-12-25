"""Lintin session/role gate for the ASR pool's read-only monitoring view."""

from fastapi import APIRouter, HTTPException, Request, Response

from podcast_news_lab.accounts.api import require_admin
from podcast_news_lab.asr.pool_monitor import ASRPoolMonitor, PoolMonitorUnavailable
from podcast_news_lab.asr.pool_monitor_models import PoolSnapshot


def create_pool_monitor_router(monitor: ASRPoolMonitor) -> APIRouter:
    router = APIRouter()

    @router.get("/api/admin/asr-pool", response_model=PoolSnapshot)
    def snapshot(request: Request, response: Response) -> PoolSnapshot:
        require_admin(request)
        response.headers["Cache-Control"] = "no-store"
        try:
            return monitor.snapshot()
        except PoolMonitorUnavailable as exc:
            raise HTTPException(503, str(exc), headers={"Cache-Control": "no-store"}) from exc

    return router
