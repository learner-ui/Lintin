"""FastAPI routes for episode audio and transcript exports."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse, Response, StreamingResponse

from podcast_news_lab.accounts.actor import current_actor
from podcast_news_lab.episodes.audio_relay import AudioRelayError, open_audio_relay
from podcast_news_lab.episodes.media_service import (
    EpisodeMediaBadRequest,
    EpisodeMediaNotFound,
    EpisodeMediaService,
)


def create_episode_media_router(
    service: EpisodeMediaService,
    *,
    episode_dependencies: Sequence[Any] = (),
    unlocked_dependencies: Sequence[Any] = (),
) -> APIRouter:
    router = APIRouter()
    ep_deps = list(episode_dependencies)
    export_deps = [*ep_deps, *unlocked_dependencies]

    @router.get("/api/episodes/{episode_id:int}/audio", dependencies=ep_deps)
    @router.head(
        "/api/episodes/{episode_id:int}/audio",
        include_in_schema=False,
        dependencies=ep_deps,
    )
    def episode_audio(
        episode_id: int, request: Request, relay: bool = False, stream: bool = False
    ) -> Response:
        if relay and current_actor().guest:
            # Guests may follow the publisher redirect for public episodes, but the
            # same-origin streaming relay stays a member capability (ADR 0001 游客预览).
            raise HTTPException(401, "登录后才能使用服务器音频中转。")
        try:
            selection = service.audio(episode_id)
        except HTTPException:
            raise
        except EpisodeMediaNotFound as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        if selection.path is not None:
            return FileResponse(selection.path, filename=selection.path.name)
        assert selection.redirect_url is not None
        if relay or stream:
            # Playback gain on iOS requires same-origin bytes too. Both paths use
            # the existing visibility-checked selection, validate every redirect,
            # and stream only; audio is never persisted on the server.
            try:
                chunks, headers, status = open_audio_relay(
                    selection.redirect_url,
                    byte_range=request.headers.get("range"),
                    if_range=request.headers.get("if-range"),
                    method=request.method,
                )
            except AudioRelayError as exc:
                raise HTTPException(502, str(exc)) from exc
            return StreamingResponse(chunks, headers=headers, status_code=status)
        return RedirectResponse(
            selection.redirect_url,
            status_code=307,
            headers={"Cache-Control": "no-store"},
        )

    @router.get("/api/episodes/{episode_id:int}/export/{kind}", dependencies=export_deps)
    def export_episode(episode_id: int, kind: str) -> Response:
        try:
            selection = service.export(episode_id, kind)
        except HTTPException:
            raise
        except (EpisodeMediaBadRequest, EpisodeMediaNotFound) as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        if selection.inline_text is not None:
            return Response(
                selection.inline_text,
                media_type=selection.media_type,
                headers={"Content-Disposition": f'inline; filename="{selection.filename}"'},
            )
        assert selection.path is not None
        return FileResponse(
            selection.path,
            filename=selection.filename or Path(selection.path).name,
        )

    return router
