"""Thin HTTP boundary for hosted passwords, profiles, and confirmed account erasure."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, SecretStr

from podcast_news_lab.accounts.api import SESSION_COOKIE, _requester, user_payload
from podcast_news_lab.accounts.credential_service import CredentialService
from podcast_news_lab.accounts.erasure_service import AccountErasureService
from podcast_news_lab.accounts.service import SESSION_TTL, AccountError


class EmailRequest(BaseModel):
    email: str


class PasswordRequest(EmailRequest):
    password: SecretStr


class ResetRequest(PasswordRequest):
    code: str


class NameRequest(BaseModel):
    display_name: str


class DeleteRequest(BaseModel):
    code: str


def create_credential_router(
    service: CredentialService, erasure: AccountErasureService, *, cookie_secure: bool
) -> APIRouter:
    router = APIRouter(tags=["account"], lifespan=erasure.lifespan)

    def call(action, *args, **kwargs):
        try:
            return action(*args, **kwargs)
        except AccountError as error:
            raise HTTPException(error.status_code, error.detail) from error

    def user_id(request: Request) -> int:
        user = getattr(request.state, "user", None)
        if user is None:
            raise HTTPException(401, "请先登录。")
        return user.id

    @router.post("/api/auth/password/login")
    def login(body: PasswordRequest, request: Request, response: Response) -> dict[str, Any]:
        token, user = call(
            service.login,
            body.email,
            body.password.get_secret_value(),
            requester=_requester(request),
        )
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

    @router.post("/api/auth/password/signup", status_code=202)
    def signup(body: PasswordRequest, request: Request) -> dict[str, str]:
        call(
            service.request_signup,
            body.email,
            body.password.get_secret_value(),
            requester=_requester(request),
        )
        return {"status": "verification_required"}

    @router.post("/api/auth/password/request-reset", status_code=202)
    def request_reset(body: EmailRequest, request: Request) -> dict[str, str]:
        call(service.send_code, body.email, "password_reset", requester=_requester(request))
        return {"status": "sent_if_registered"}

    @router.post("/api/auth/password/reset")
    def reset(body: ResetRequest, response: Response) -> dict[str, str]:
        call(service.reset_password, body.email, body.code, body.password.get_secret_value())
        response.delete_cookie(
            SESSION_COOKIE, path="/", httponly=True, secure=cookie_secure, samesite="lax"
        )
        response.headers["Cache-Control"] = "no-store"
        return {"status": "password_updated"}

    @router.get("/api/account")
    def profile(request: Request, response: Response) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        return call(service.profile, user_id(request))

    @router.patch("/api/account")
    def update_profile(body: NameRequest, request: Request) -> dict[str, Any]:
        return call(service.update_name, user_id(request), body.display_name)

    @router.post("/api/account/delete-code", status_code=202)
    def delete_code(request: Request) -> dict[str, str]:
        call(erasure.request_code, user_id(request), requester=_requester(request))
        return {"status": "sent"}

    @router.delete("/api/account")
    def delete_account(body: DeleteRequest, request: Request, response: Response) -> dict[str, Any]:
        pending = call(erasure.erase, user_id(request), body.code)
        response.delete_cookie(
            SESSION_COOKIE, path="/", httponly=True, secure=cookie_secure, samesite="lax"
        )
        response.headers["Cache-Control"] = "no-store"
        return {"status": "deleted", "cleanup_pending": pending}

    return router
