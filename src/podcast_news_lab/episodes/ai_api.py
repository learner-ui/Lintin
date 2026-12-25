"""FastAPI boundary for episode AI task dispatch."""

from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException

from podcast_news_lab.api.schemas import AIEpisodeRequest
from podcast_news_lab.episodes.ai_service import EpisodeAIService
from podcast_news_lab.episodes.cleanup_service import EpisodeCleanupConflict
from podcast_news_lab.episodes.knowledge_service import EpisodeKnowledgeConflict
from podcast_news_lab.episodes.review_service import EpisodeReviewConflict


def create_episode_ai_router(
    service: EpisodeAIService,
    *,
    provider_error_detail,
) -> APIRouter:
    router = APIRouter()

    @router.post("/api/episodes/{episode_id}/ai")
    def generate_episode_ai(
        episode_id: int,
        request: AIEpisodeRequest,
    ) -> dict[str, object]:
        try:
            return service.generate(
                episode_id,
                task=request.task,
                provider_id=request.provider_id,
            )
        except HTTPException:
            raise
        except EpisodeCleanupConflict as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except EpisodeKnowledgeConflict as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except EpisodeReviewConflict as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except (httpx.HTTPStatusError, httpx.TimeoutException) as exc:
            if request.task == "cleanup":
                raise
            raise HTTPException(503, provider_error_detail(exc)) from exc
        except Exception as exc:
            if request.task == "cleanup":
                raise
            raise HTTPException(502, f"AI generation failed: {exc}") from exc

    return router
