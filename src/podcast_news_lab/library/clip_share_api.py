"""HTTP boundary for opt-in clip sharing, with no cached grants."""

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, StrictBool

from podcast_news_lab.library.clip_share_service import ClipShareService


class ClipShareUpdate(BaseModel):
    enabled: StrictBool


def create_clip_share_router(service: ClipShareService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/clips/{clip_id}/share")
    def read_share(clip_id: str, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return service.state(clip_id)
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.put("/api/clips/{clip_id}/share")
    def update_share(clip_id: str, request: ClipShareUpdate, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return service.update(clip_id, request.enabled)
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.get("/api/shared/clips/{token}")
    def shared_clip(token: str, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return service.read(token)
        except LookupError as exc:
            raise HTTPException(404, "Share unavailable") from exc

    return router
