"""FastAPI boundary for explicitly retried episode AI post-processing."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from podcast_news_lab.ai.errors import AIServiceError
from podcast_news_lab.ai.provider_api import raise_ai_http_error
from podcast_news_lab.api.schemas import ProcessAIRequest
from podcast_news_lab.episodes.processing_service import (
    EpisodeAIProcessingConflict,
    EpisodeProcessingNotFound,
    EpisodeProcessingService,
)


def create_episode_ai_processing_router(service: EpisodeProcessingService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/episodes/{episode_id:int}/process-ai")
    def process_episode_ai(episode_id: int, request: ProcessAIRequest) -> dict[str, object]:
        try:
            return service.start_ai(episode_id, provider_id=request.provider_id)
        except HTTPException:
            raise
        except EpisodeProcessingNotFound as exc:
            raise HTTPException(404, str(exc)) from exc
        except EpisodeAIProcessingConflict as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except AIServiceError as exc:
            raise_ai_http_error(exc)
            raise AssertionError("AI error mapping must raise") from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc

    return router
