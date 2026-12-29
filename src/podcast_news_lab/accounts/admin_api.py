"""Thin, administrator-only HTTP surface for the hosted account database."""

from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from podcast_news_lab.accounts.admin_models import (
    AdminActionBody,
    AdminActionResult,
    AdminUserDetail,
    AdminUserError,
    AdminUserPage,
    UserRole,
    UserSort,
)
from podcast_news_lab.accounts.admin_service import AdminUserService
from podcast_news_lab.accounts.api import require_admin
from podcast_news_lab.accounts.service import AccountError


class LegacyInviteBody(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    role: UserRole = "member"


class LegacyDisableBody(BaseModel):
    email: str = Field(min_length=3, max_length=254)


class LegacyBalanceBody(BaseModel):
    balance: int = Field(ge=0, le=1_000_000, strict=True)
    reason: str = Field(default="管理员调整", min_length=1, max_length=200)


def create_admin_users_router(service: AdminUserService) -> APIRouter:
    router = APIRouter()

    def call(action, *args, **kwargs):
        try:
            return action(*args, **kwargs)
        except AdminUserError as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except AccountError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc

    @router.get("/api/admin/users", response_model=AdminUserPage)
    def users(
        request: Request,
        response: Response,
        q: str = Query(default="", max_length=100),
        status: Literal["all", "active", "disabled", "invited"] = "all",
        role: Literal["all", "admin", "member"] = "all",
        source: Literal["all", "legacy", "admin_invite", "self_signup"] = "all",
        sort: UserSort = "created",
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=20, ge=1, le=100),
    ):
        admin = require_admin(request)
        response.headers["Cache-Control"] = "no-store"
        return service.page(
            admin.id,
            q=q.strip(),
            status=status,
            role=role,
            source=source,
            sort=sort,
            page=page,
            page_size=page_size,
        )

    @router.get("/api/admin/users/{user_id:int}", response_model=AdminUserDetail)
    def detail(user_id: int, request: Request, response: Response):
        admin = require_admin(request)
        response.headers["Cache-Control"] = "no-store"
        return call(service.detail, admin.id, user_id)

    @router.post("/api/admin/users/{user_id:int}/actions", response_model=AdminActionResult)
    def action(user_id: int, body: AdminActionBody, request: Request, response: Response):
        admin = require_admin(request)
        response.headers["Cache-Control"] = "no-store"
        return call(service.perform, admin.id, user_id, body.model_dump())

    # Old clients retain their URLs, but all writes use the same audit and guards.
    @router.post("/api/admin/users")
    def invite(body: LegacyInviteBody, request: Request):
        return {
            "user": call(service.legacy_invite, require_admin(request).id, body.email, body.role)
        }

    @router.post("/api/admin/users/disable")
    def disable(body: LegacyDisableBody, request: Request):
        call(service.legacy_disable, require_admin(request).id, body.email)
        return {"disabled": True}

    @router.post("/api/admin/users/{user_id:int}/credits")
    def credits(user_id: int, body: LegacyBalanceBody, request: Request):
        return call(
            service.legacy_credits, require_admin(request).id, user_id, body.balance, body.reason
        )

    return router
