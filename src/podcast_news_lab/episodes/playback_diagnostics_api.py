"""Authenticated, narrow input boundary for mobile playback investigation."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field

from podcast_news_lab.episodes.playback_diagnostics import PlaybackDiagnostics


class PlaybackDiagnostic(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attempt_id: UUID
    phase: Literal[
        "ended",
        "advance_ready",
        "play_requested",
        "play_resolved",
        "play_rejected",
        "loadedmetadata",
        "canplay",
        "playing",
        "waiting",
        "stalled",
        "error",
        "first_progress",
        "after_5s",
        "foreground",
        "pause",
        "cancelled",
        "advance_failed",
    ]
    elapsed_ms: float = Field(ge=0, le=86_400_000, allow_inf_nan=False)
    visibility: Literal["visible", "hidden", "unknown"]
    ready_state: int = Field(ge=0, le=4)
    network_state: int = Field(ge=0, le=3)
    paused: bool
    position_seconds: float = Field(ge=0, le=86_400_000, allow_inf_nan=False)
    duration_seconds: float | None = Field(default=None, ge=0, le=86_400_000, allow_inf_nan=False)
    media_error: int | None = Field(default=None, ge=1, le=4)
    play_result: Literal["not_called", "pending", "fulfilled", "rejected"]
    error_name: Literal["none", "NotAllowedError", "AbortError", "NotSupportedError", "Other"]
    context_state: Literal["none", "running", "suspended", "interrupted", "closed", "unknown"]
    session_type: Literal["auto", "playback", "other", "unsupported"]
    session_state: Literal["active", "inactive", "interrupted", "unknown", "unsupported"]
    source_kind: Literal["direct", "relay", "blob", "none"]
    browser: Literal["safari", "chrome", "wechat", "other"]
    ios_major: int | None = Field(default=None, ge=1, le=99)
    display_mode: Literal["browser", "standalone", "unknown"] = "unknown"
    muted: bool | None = None
    volume: float | None = Field(default=None, ge=0, le=1, allow_inf_nan=False)
    media_session_state: Literal["none", "paused", "playing", "unsupported"] = "unsupported"


def create_playback_diagnostics_router(service: PlaybackDiagnostics) -> APIRouter:
    router = APIRouter()

    @router.post("/api/playback/diagnostics", status_code=204, response_class=Response)
    def record_playback_diagnostic(event: PlaybackDiagnostic) -> Response:
        service.record(event.model_dump(mode="json"))
        return Response(status_code=204)

    return router
