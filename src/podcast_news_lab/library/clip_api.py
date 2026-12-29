"""FastAPI boundary for Clip media and memberships."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, BackgroundTasks, HTTPException, Query
from fastapi.responses import FileResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.types import Receive, Scope, Send

from podcast_news_lab.ai.errors import AIServiceError
from podcast_news_lab.api.schemas import ClipCreate
from podcast_news_lab.library.clip_creation_service import ClipCreationService
from podcast_news_lab.library.clip_service import ClipError, ClipService
from podcast_news_lab.library.clip_stream import ClipPlayback
from podcast_news_lab.library.list_identity_store import ListKindMismatch


class _ClipResponse(StreamingResponse):
    def __init__(self, playback: ClipPlayback) -> None:
        self.playback = playback
        super().__init__(playback, media_type="audio/aac", headers={"Cache-Control": "no-store"})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            # Also release the primed decoder if the client disconnects before the first write.
            await run_in_threadpool(self.playback.close)


def _raise_clip_error(exc: ClipError) -> None:
    raise HTTPException(exc.status_code, exc.detail) from exc


def create_clip_router(
    service: ClipService, creation: ClipCreationService | None = None
) -> APIRouter:
    router = APIRouter()

    @router.post("/api/clips")
    def create_clip(request: ClipCreate, background: BackgroundTasks) -> dict[str, Any]:
        try:
            if request.auto_summary is not None:
                if creation is None:
                    raise HTTPException(503, "Automatic summary is not configured")
                return creation.create(
                    **request.model_dump(exclude={"auto_summary"}),
                    auto_summary=request.auto_summary,
                    schedule=background.add_task,
                )
            return service.create(
                episode_id=request.episode_id,
                start_seconds=request.start_seconds,
                end_seconds=request.end_seconds,
                title=request.title,
            )
        except AIServiceError as exc:
            raise HTTPException(409, str(exc)) from exc
        except ClipError as exc:
            _raise_clip_error(exc)
        raise AssertionError("unreachable")

    @router.get("/api/clips")
    def list_clips(limit: int = Query(default=100, ge=1, le=500)) -> list[dict[str, Any]]:
        return service.list(limit=limit)

    @router.put("/api/lists/{list_id:int}/clips/{clip_id}")
    def add_list_clip(list_id: int, clip_id: str) -> dict[str, Any]:
        try:
            return service.add_to_list(list_id, clip_id)
        except ListKindMismatch as exc:
            raise HTTPException(409, str(exc)) from exc
        except ClipError as exc:
            _raise_clip_error(exc)
        raise AssertionError("unreachable")

    @router.get("/api/clips/{clip_id}")
    def get_clip(clip_id: str) -> dict[str, Any]:
        try:
            return service.detail(clip_id)
        except ClipError as exc:
            _raise_clip_error(exc)
        raise AssertionError("unreachable")

    @router.delete("/api/clips/{clip_id}/list")
    def remove_clip_list(clip_id: str) -> dict[str, Any]:
        try:
            return service.remove_from_list(clip_id)
        except ClipError as exc:
            _raise_clip_error(exc)
        raise AssertionError("unreachable")

    @router.delete("/api/clips/{clip_id}")
    def delete_clip(clip_id: str) -> dict[str, Any]:
        try:
            return service.delete(clip_id)
        except ClipError as exc:
            _raise_clip_error(exc)
        raise AssertionError("unreachable")

    @router.get("/api/clips/{clip_id}/audio", response_model=None)
    def clip_audio(clip_id: str) -> FileResponse | StreamingResponse:
        try:
            stream = service.audio_stream(clip_id)
            if stream is not None:
                # Hosted reference Clip: cut from the source now, nothing stored.
                return _ClipResponse(stream)
            path = service.audio_path(clip_id)
        except ClipError as exc:
            _raise_clip_error(exc)
        return FileResponse(path, media_type="audio/mp4", filename=path.name)

    return router
