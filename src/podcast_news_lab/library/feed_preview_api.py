"""HTTP boundary for read-only, opt-in RSS previews."""

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from podcast_news_lab.library.feed_preview_service import FeedPreviewService


class FeedPreviewRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2000)


class FeedPreviewResponse(BaseModel):
    title: str
    image_url: str | None
    url: str


def create_feed_preview_router(service: FeedPreviewService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/podcasts/import-preview", response_model=FeedPreviewResponse)
    def preview(request: FeedPreviewRequest) -> dict:
        try:
            return service.preview(request.url)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    return router
