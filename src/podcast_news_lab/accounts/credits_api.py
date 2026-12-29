"""HTTP routes for user credits, daily checkin, unlocking and processing cost estimate."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.api import require_admin
from podcast_news_lab.accounts.credits_service import CreditsService, EpisodeNotProcessed
from podcast_news_lab.accounts.credits_store import (
    CreditsStore,
    CreditsUserNotFound,
    InsufficientCreditsError,
)


def create_credits_router(
    store: CreditsStore,
    service: CreditsService,
    *,
    episode_processed: Callable[[int], bool | None],
    episode_dependencies: Sequence[Any] = (),
) -> APIRouter:
    """`episode_processed` returns None for an unknown episode."""
    router = APIRouter()
    ep_deps = list(episode_dependencies)

    def _summary(user_id: int, credits: dict[str, Any]) -> dict[str, Any]:
        return {
            "credits": credits,
            "checked_in_today": credits.get("checked_in_today", False),
            "recent_transactions": store.list_transactions(user_id, limit=30),
            "checkin_dates": store.list_checkin_dates(user_id),
        }

    @router.get("/api/user/credits")
    def get_user_credits() -> dict[str, Any]:
        user_id = current_user_id()
        try:
            # Failed transcriptions are refunded whenever the balance is looked at, so a
            # restart between failure and refund still settles.
            service.settle(user_id=user_id)
            return _summary(user_id, store.get_or_create(user_id))
        except CreditsUserNotFound as exc:
            raise HTTPException(403, str(exc)) from exc

    @router.get("/api/admin/credits")
    def admin_balances(request: Request) -> dict[str, Any]:
        require_admin(request)
        balances = store.balances()
        return {"balances": {str(user_id): balance for user_id, balance in balances.items()}}

    @router.post("/api/user/credits/checkin")
    def daily_checkin() -> dict[str, Any]:
        user_id = current_user_id()
        try:
            success, message, credits = store.checkin(user_id)
        except CreditsUserNotFound as exc:
            raise HTTPException(403, str(exc)) from exc
        return {"success": success, "message": message, **_summary(user_id, credits)}

    @router.post("/api/episodes/{episode_id:int}/unlock", dependencies=ep_deps)
    def unlock_episode(episode_id: int) -> dict[str, Any]:
        processed = episode_processed(episode_id)
        if processed is None:
            raise HTTPException(404, "单集不存在")
        try:
            return service.unlock(current_user_id(), episode_id, processed=processed)
        except EpisodeNotProcessed as exc:
            raise HTTPException(409, "这期节目还没有人处理，请直接处理。") from exc
        except InsufficientCreditsError as exc:
            raise HTTPException(402, str(exc)) from exc
        except CreditsUserNotFound as exc:
            raise HTTPException(403, str(exc)) from exc

    @router.get("/api/episodes/{episode_id:int}/estimate-credits", dependencies=ep_deps)
    def estimate_episode_credits(episode_id: int) -> dict[str, Any]:
        info = store.get_episode_estimate(episode_id)
        if info is None:
            raise HTTPException(404, "单集不存在")
        try:
            credits = store.get_or_create(current_user_id())
        except CreditsUserNotFound as exc:
            raise HTTPException(403, str(exc)) from exc
        required = int(info["required_credits"])
        balance = int(credits["balance"])
        return {
            **info,
            "user_balance": balance,
            "sufficient": balance >= required,
            "shortage": max(0, required - balance),
            "checked_in_today": credits.get("checked_in_today", False),
        }

    return router
