"""FastAPI boundary for the opt-in episode summary preview."""

from __future__ import annotations

import httpx
from fastapi import APIRouter, Depends, HTTPException

from podcast_news_lab.accounts.api import hosted_admin_dependency
from podcast_news_lab.api.schemas import SummaryPreviewRequest
from podcast_news_lab.episodes.summary_service import (
    EpisodeSummaryConflict,
    EpisodeSummaryService,
)


def create_episode_summary_router(
    service: EpisodeSummaryService,
    *,
    provider_error_detail,
) -> APIRouter:
    router = APIRouter()
    admin_only = [
        Depends(hosted_admin_dependency(detail="重新生成与复核 AI 结果只有管理员可以操作。"))
    ]

    @router.post("/api/episodes/{episode_id:int}/summary-preview", dependencies=admin_only)
    def preview_episode_summary(
        episode_id: int,
        request: SummaryPreviewRequest,
    ) -> dict[str, object]:
        try:
            return service.generate(
                episode_id,
                provider_id=request.provider_id,
                summary_mode=request.summary_mode,
                summary_profile=request.summary_profile,
            )
        except HTTPException:
            raise
        except LookupError as exc:
            raise HTTPException(404, "Episode not found") from exc
        except EpisodeSummaryConflict as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except (httpx.HTTPStatusError, httpx.TimeoutException) as exc:
            raise HTTPException(503, provider_error_detail(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, f"AI summary preview failed: {exc}") from exc

    return router
