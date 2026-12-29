"""Explicitly requested transcript clip selection; reads never call a model."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StrictBool

from podcast_news_lab.accounts.credits_store import InsufficientCreditsError
from podcast_news_lab.ai.errors import AIServiceError
from podcast_news_lab.library.clip_boundary_service import ClipBoundaryService
from podcast_news_lab.library.clip_service import ClipError


class ClipBoundaryRequest(BaseModel):
    confirmed: StrictBool
    anchor_id: int = Field(ge=0)
    provider_id: int = Field(gt=0)


def create_clip_boundary_router(service: ClipBoundaryService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/episodes/{episode_id:int}/clip-range")
    def plan(episode_id: int, request: ClipBoundaryRequest) -> dict:
        if not request.confirmed:
            raise HTTPException(422, "Explicit selection confirmation is required")
        try:
            return service.plan(episode_id, request.anchor_id, request.provider_id)
        except InsufficientCreditsError as exc:
            raise HTTPException(402, str(exc)) from exc
        except ClipError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc
        except AIServiceError as exc:
            raise HTTPException(409, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(
                422, "Model did not return a valid source range; retry selection"
            ) from exc
        except Exception as exc:
            raise HTTPException(502, "模型选段失败，请检查模型服务后重试；尚未创建片段。") from exc

    return router
