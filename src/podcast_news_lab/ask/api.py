"""FastAPI boundary for library Ask and episode chat."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from podcast_news_lab.accounts.credits_store import CreditsUserNotFound, InsufficientCreditsError
from podcast_news_lab.api.schemas import AskRequest
from podcast_news_lab.ask.billing import BilledAskService, EpisodeLocked
from podcast_news_lab.ask.streaming import answer_events


def create_ask_router(service: BilledAskService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/ask")
    def ask(request: AskRequest) -> dict[str, object]:
        try:
            return service.answer(request)
        except (InsufficientCreditsError, EpisodeLocked) as exc:
            raise HTTPException(402, str(exc)) from exc
        except CreditsUserNotFound as exc:
            raise HTTPException(403, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @router.post("/api/ask/stream")
    def stream_episode_answer(request: AskRequest) -> StreamingResponse:
        if request.episode_id is None or request.episode_id < 1:
            raise HTTPException(422, "Episode chat requires a current episode")
        try:
            receipt = service.charge(request)
        except (InsufficientCreditsError, EpisodeLocked) as exc:
            raise HTTPException(402, str(exc)) from exc
        except CreditsUserNotFound as exc:
            raise HTTPException(403, str(exc)) from exc
        return StreamingResponse(
            answer_events(lambda emit: service.answer_charged(request, receipt, emit=emit)),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        )

    return router
