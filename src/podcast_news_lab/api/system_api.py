"""FastAPI boundary for local API health and statistics."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from podcast_news_lab.api.system_service import SystemService


def create_system_router(service: SystemService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/health")
    def health() -> dict[str, Any]:
        return service.health()

    @router.get("/api/health/integrity")
    def integrity(timeout_seconds: float = 30.0) -> dict[str, Any]:
        return service.integrity(timeout_seconds=timeout_seconds)

    @router.get("/api/stats")
    def stats() -> dict[str, Any]:
        return service.stats()

    return router
