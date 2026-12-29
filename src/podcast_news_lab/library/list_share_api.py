"""HTTP boundaries for opt-in, revocable local list sharing."""

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, StrictBool

from podcast_news_lab.library.list_share_service import ListShareService


class ListShareUpdate(BaseModel):
    enabled: StrictBool


def create_list_share_router(service: ListShareService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/lists/{list_id:int}/share")
    def read_share(list_id: int, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return service.state(list_id)
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.put("/api/lists/{list_id:int}/share")
    def update_share(list_id: int, request: ListShareUpdate) -> dict:
        try:
            return service.update(list_id, request.enabled)
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.get("/api/shared/lists/{token}")
    def shared_list(token: str, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            return service.read(token)
        except LookupError as exc:
            raise HTTPException(404, "Share unavailable") from exc

    return router
