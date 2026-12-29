"""FastAPI boundary for episode state updates."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from podcast_news_lab.api.schemas import StateUpdate
from podcast_news_lab.episodes.state_service import EpisodeNotReadable, EpisodeStateService
from podcast_news_lab.episodes.state_store import PlaybackConflict
from podcast_news_lab.library.list_identity_store import ListKindMismatch


class PlaybackStart(BaseModel):
    request_id: str = Field(min_length=1, max_length=100)
    expected_account_scope: str | None = Field(default=None, max_length=100)
    start_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False)


class PlaybackAdvance(BaseModel):
    request_id: str = Field(min_length=1, max_length=100)
    expected_account_scope: str | None = Field(default=None, max_length=100)
    expected_playback_revision: int = Field(ge=0)
    position_seconds: float = Field(ge=0, allow_inf_nan=False)


def create_episode_state_router(service: EpisodeStateService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/episodes/{episode_id:int}/state")
    def get_state(episode_id: int) -> dict[str, object]:
        return service.get(episode_id)

    @router.post("/api/episodes/{episode_id:int}/playback/start")
    def start_playback(episode_id: int, request: PlaybackStart) -> dict[str, object]:
        try:
            return service.start(episode_id, **request.model_dump())
        except PlaybackConflict as error:
            raise HTTPException(status_code=409, detail="播放账号已改变，请刷新页面。") from error

    @router.post("/api/episodes/{episode_id:int}/playback/advance")
    def advance_playback(episode_id: int, request: PlaybackAdvance) -> dict[str, object]:
        try:
            return service.advance(episode_id, **request.model_dump())
        except PlaybackConflict as error:
            raise HTTPException(
                status_code=409, detail={"code": "playback_conflict", "state": error.state}
            ) from error

    @router.put("/api/episodes/{episode_id:int}/state")
    def update_state(episode_id: int, update: StateUpdate) -> dict[str, object]:
        try:
            return service.update(
                episode_id,
                **update.model_dump(),
                list_name_provided="list_name" in update.model_fields_set,
            )
        except PlaybackConflict as error:
            raise HTTPException(
                status_code=409, detail={"code": "playback_conflict", "state": error.state}
            ) from error
        except (EpisodeNotReadable, ListKindMismatch) as error:
            raise HTTPException(status_code=409, detail=str(error)) from error

    return router
