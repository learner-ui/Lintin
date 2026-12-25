"""HTTP confirmation and status boundary for independent clip summaries."""

from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, StrictBool

from podcast_news_lab.accounts.credits_store import InsufficientCreditsError
from podcast_news_lab.ai.errors import AIServiceError
from podcast_news_lab.library.clip_service import ClipError
from podcast_news_lab.library.clip_summary_service import ClipSummaryService
from podcast_news_lab.library.clip_summary_store import ClipSummaryConflict


class ClipSummaryRequest(BaseModel):
    confirmed: StrictBool
    provider_id: int = Field(gt=0)
    request_id: UUID


def create_clip_summary_router(service: ClipSummaryService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/clips/{clip_id}/summary")
    def state(clip_id: str) -> dict:
        try:
            return service.state(clip_id)
        except ClipError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc

    @router.post("/api/clips/{clip_id}/summary")
    def generate(clip_id: str, request: ClipSummaryRequest) -> dict:
        if not request.confirmed:
            raise HTTPException(422, "Explicit confirmation is required")
        try:
            return service.generate(
                clip_id,
                request_id=str(request.request_id),
                provider_id=request.provider_id,
            )
        except InsufficientCreditsError as exc:
            raise HTTPException(402, str(exc)) from exc
        except ClipError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc
        except (ClipSummaryConflict, AIServiceError) as exc:
            raise HTTPException(409, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(
                502, "Clip summary failed; check its status before retrying"
            ) from exc

    return router
