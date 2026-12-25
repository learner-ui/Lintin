"""HTTP boundary for hosted accounts and the session gate in front of every other route."""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from podcast_news_lab.accounts.actor import (
    GUEST,
    Actor,
    current_actor,
    reset_actor,
    set_actor,
)
from podcast_news_lab.accounts.service import SESSION_TTL, AccountError, AccountService
from podcast_news_lab.accounts.store import User
from podcast_news_lab.accounts.visibility import episode_public, episode_visible
from podcast_news_lab.db import Database

SESSION_COOKIE = "lintin_session"
# Everything else, including OpenAPI and media, requires a valid session in hosted mode.
PUBLIC_PATHS = frozenset(
    {
        "/api/health",
        "/api/auth/me",
        "/api/auth/request-code",
        "/api/auth/verify",
        "/api/auth/logout",
        "/api/auth/password/login",
        "/api/auth/password/signup",
        "/api/auth/password/request-reset",
        "/api/auth/password/reset",
    }
)


class EmailBody(BaseModel):
    email: str = Field(min_length=3, max_length=254)


class VerifyBody(EmailBody):
    code: str = Field(pattern=r"^\s*\d{6}\s*$")


def user_payload(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "email": user.email,
        "role": user.role,
        "status": user.status,
        "display_name": user.display_name,
        "created_at": user.created_at,
    }


def _requester(request: Request) -> str | None:
    # uvicorn listens on loopback behind the same-origin Next proxy, which forwards the client.
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return forwarded or (request.client.host if request.client else None)


def require_admin(request: Request) -> User:
    user = getattr(request.state, "user", None)
    if user is None or user.role != "admin":
        raise HTTPException(403, "需要管理员权限。")
    return user


def create_accounts_router(service: AccountService | None, *, cookie_secure: bool) -> APIRouter:
    router = APIRouter()

    @router.get("/api/auth/me")
    def me(request: Request) -> Any:
        if service is None:
            return {"mode": "local", "user": None}
        user = service.session_user(request.cookies.get(SESSION_COOKIE))
        if user is None:
            return JSONResponse(
                {"mode": "hosted", "user": None, "self_signup": service.self_signup},
                status_code=401,
                headers={"Cache-Control": "no-store"},
            )
        return {"mode": "hosted", "user": user_payload(user)}

    if service is None:
        return router

    def call(action, *args, **kwargs):
        try:
            return action(*args, **kwargs)
        except AccountError as error:
            raise HTTPException(error.status_code, error.detail) from error

    @router.post("/api/auth/request-code", status_code=202)
    def request_code(body: EmailBody, request: Request) -> dict[str, str]:
        call(service.request_code, body.email, requester=_requester(request))
        return {"status": "sent_if_invited"}

    @router.post("/api/auth/verify")
    def verify(body: VerifyBody, response: Response) -> dict[str, Any]:
        token, user = call(service.verify_code, body.email, body.code)
        response.set_cookie(
            SESSION_COOKIE,
            token,
            max_age=int(SESSION_TTL.total_seconds()),
            httponly=True,
            secure=cookie_secure,
            samesite="lax",
            path="/",
        )
        response.headers["Cache-Control"] = "no-store"
        return {"user": user_payload(user)}

    @router.post("/api/auth/logout")
    def logout(request: Request, response: Response) -> dict[str, str]:
        service.logout(request.cookies.get(SESSION_COOKIE))
        response.delete_cookie(
            SESSION_COOKIE, path="/", httponly=True, secure=cookie_secure, samesite="lax"
        )
        return {"status": "signed_out"}

    return router


class RequireSession:
    """Reject every non-public request without a valid session before any router runs.

    Hosted guest preview (ADR 0001): when no session exists and the request matches
    the explicit public read allowlist, the request continues as the ``GUEST`` actor.
    The matcher is default-deny, so unknown paths and write methods still get 401 and
    nothing personal ever resolves for a guest.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        service: AccountService,
        public_read: Callable[[str, str], bool] | None = None,
    ) -> None:
        self.app = app
        self.service = service
        self.public_read = public_read

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in {"http", "websocket"} or scope["path"] in PUBLIC_PATHS:
            await self.app(scope, receive, send)
            return
        token = HTTPConnection(scope).cookies.get(SESSION_COOKIE)
        user = await run_in_threadpool(self.service.session_user, token)
        if user is None:
            if (
                scope["type"] == "http"
                and self.public_read is not None
                and self.public_read(scope["path"], scope.get("method", "GET"))
            ):
                guest_token = set_actor(GUEST)
                try:
                    await self.app(scope, receive, send)
                finally:
                    reset_actor(guest_token)
                return
            if scope["type"] == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            response = JSONResponse(
                {"detail": "请先登录。", "login_required": True},
                status_code=401,
                headers={"Cache-Control": "no-store"},
            )
            await response(scope, receive, send)
            return
        scope.setdefault("state", {})["user"] = user
        token = set_actor(Actor(user_id=user.id, hosted=True))
        try:
            await self.app(scope, receive, send)
        finally:
            reset_actor(token)


EPISODE_PATHS = (
    re.compile(r"/api/episodes/(\d+)(?:/.*)?"),
    re.compile(r"/api/lists/\d+/episodes/(\d+)"),
)


PROVIDER_SETTINGS_PATH = re.compile(
    r"/api/(?:ai/(?:settings|providers|models|test)|asr/providers)(?:/.*)?"
)
# Paid ASR verification history and the AI key pool belong to the Developer settings only.
PROVIDER_ADMIN_READ_PATH = re.compile(
    r"/api/(?:asr/providers/(?:\d+/)?verification-runs|ai/providers/\d+/keys)(?:/.*)?"
)
READ_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


class ProviderSettingsAdminGate:
    """Only admins change provider settings or spend the platform key on them (ADR 0001 §4).

    Members keep the reads that features use to see whether a model is configured. Without
    this, a member could point a provider at their own host and receive the stored key.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        writes_settings = scope.get("method") not in READ_METHODS and bool(
            PROVIDER_SETTINGS_PATH.fullmatch(path)
        )
        if (
            scope["type"] == "http"
            and (writes_settings or PROVIDER_ADMIN_READ_PATH.fullmatch(path))
            and not _is_admin(scope)
        ):
            response = JSONResponse(
                {"detail": "模型与语音识别配置只有管理员可以修改。"}, status_code=403
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


def viewer_is_member(request: Request) -> bool:
    """A hosted non-admin: sees providers without their addresses or credentials (§4)."""
    user = getattr(request.state, "user", None)
    return user is not None and user.role != "admin"


def _is_admin(scope: Scope) -> bool:
    user = scope.get("state", {}).get("user")
    return user is not None and user.role == "admin"


# Regenerating an episode's AI, AI review and summary previews rewrite or probe results that
# every user who unlocked the episode shares, so members cannot start them.
ADMIN_EPISODE_ACTION = re.compile(r"/api/episodes/\d+/(?:ai|summary-preview)")
# Processed content beyond the episode page: unlocked like the page itself (ADR 0001 §7).
UNLOCKED_EPISODE_CONTENT = re.compile(
    r"/api/episodes/(\d+)/(?:export/[^/]+|translations|speakers|asr-runs|clip-range|process-ai)"
)


class EpisodeAccessGate:
    """Hosted episode actions: admin-only rewrites, and processed content only once unlocked."""

    def __init__(self, app: ASGIApp, *, locked: Callable[[int], bool]) -> None:
        self.app = app
        self.locked = locked

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            path = scope["path"]
            if (
                scope["method"] == "POST"
                and ADMIN_EPISODE_ACTION.fullmatch(path)
                and not _is_admin(scope)
            ):
                response = JSONResponse(
                    {"detail": "重新生成与复核 AI 结果只有管理员可以操作。"}, status_code=403
                )
                await response(scope, receive, send)
                return
            match = UNLOCKED_EPISODE_CONTENT.fullmatch(path)
            if match and await run_in_threadpool(self.locked, int(match.group(1))):
                response = JSONResponse(
                    {
                        "detail": "这期节目已有人处理完成，解锁后才能使用。",
                        "unlock_required": True,
                    },
                    status_code=402,
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


class EpisodeVisibilityGate:
    """404 for every route addressing another user's private episode (inside RequireSession)."""

    def __init__(self, app: ASGIApp, *, database: Database) -> None:
        self.app = app
        self.database = database

    def _visible(self, episode_id: int) -> bool:
        actor = current_actor()
        with self.database.connect() as connection:
            if actor.guest:
                # Guests hold no private-access grants: the public catalog is all they see.
                return episode_public(connection, episode_id)
            return episode_visible(connection, episode_id, actor.user_id)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in {"http", "websocket"}:
            for pattern in EPISODE_PATHS:
                match = pattern.fullmatch(scope["path"])
                if match and not await run_in_threadpool(self._visible, int(match.group(1))):
                    if scope["type"] == "websocket":
                        await send({"type": "websocket.close", "code": 1008})
                        return
                    response = JSONResponse({"detail": "Episode not found"}, status_code=404)
                    await response(scope, receive, send)
                    return
        await self.app(scope, receive, send)
