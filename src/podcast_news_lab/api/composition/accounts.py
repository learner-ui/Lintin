"""Account route composition: identity probe everywhere, login and session gate when hosted."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from fastapi import FastAPI
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from starlette.responses import JSONResponse

from podcast_news_lab.accounts import (
    AccountService,
    AccountStore,
    Mailer,
    RequireSession,
    create_accounts_router,
    load_or_create_secret,
)
from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.admin_api import create_admin_users_router
from podcast_news_lab.accounts.admin_query_store import AdminUserQueryStore
from podcast_news_lab.accounts.admin_service import AdminUserService
from podcast_news_lab.accounts.admin_store import AdminUserStore
from podcast_news_lab.accounts.api import (
    EpisodeAccessGate,
    EpisodeUnlockRequiredError,
    EpisodeVisibilityGate,
    ProviderSettingsAdminGate,
)
from podcast_news_lab.accounts.credential_api import create_credential_router
from podcast_news_lab.accounts.credential_service import CredentialService
from podcast_news_lab.accounts.credential_store import CredentialStore
from podcast_news_lab.accounts.credits_api import create_credits_router
from podcast_news_lab.accounts.credits_service import UNLOCK_COST, CreditsService
from podcast_news_lab.accounts.credits_store import CreditsStore
from podcast_news_lab.accounts.erasure_service import AccountErasureService
from podcast_news_lab.accounts.erasure_store import AccountErasureStore
from podcast_news_lab.db import Database


@dataclass(frozen=True)
class HostedAccountsConfig:
    mailer: Mailer | None
    cookie_secure: bool = True
    # Hosted policy carried with the same switch: uploaded audio retention (ADR 0002).
    upload_retention_days: int = 90
    # Self signup (ADR 0001 游客预览): disabled until the deployment opts in; the
    # initial grant only applies to accounts created through that flow, never to
    # invited, legacy or local accounts.
    self_signup: bool = False
    signup_initial_credits: int = 200
    # Site-wide budgets: signup code mails per day and new grant-carrying accounts
    # per day. Exhaustion blocks new signups only; existing users keep logging in.
    signup_daily_code_cap: int = 100
    signup_daily_account_cap: int = 50


def install_accounts(
    app: FastAPI,
    *,
    database: Database,
    data_root: Path,
    hosted: HostedAccountsConfig | None,
    episode_locked: Callable[[int], bool] | None = None,
    public_read: Callable[[str, str], bool] | None = None,
) -> AccountService | None:
    store = AccountStore(database)
    # Registered locally for a stable OpenAPI contract; require_admin denies all
    # local-mode calls because local mode does not install a hosted identity.
    app.include_router(
        create_admin_users_router(
            AdminUserService(
                AdminUserStore(database, store, CreditsStore(database)),
                AdminUserQueryStore(database),
            )
        )
    )
    if hosted is None:
        app.include_router(create_accounts_router(None, cookie_secure=False))
        return None
    service = AccountService(
        store,
        secret=load_or_create_secret(data_root / "secrets" / "auth-key"),
        mailer=hosted.mailer,
        self_signup=hosted.self_signup,
        signup_initial_credits=hosted.signup_initial_credits,
        signup_daily_code_cap=hosted.signup_daily_code_cap,
        signup_daily_account_cap=hosted.signup_daily_account_cap,
    )
    app.include_router(create_accounts_router(service, cookie_secure=hosted.cookie_secure))
    credentials = CredentialService(service, CredentialStore(database))
    erasure = AccountErasureService(AccountErasureStore(database), credentials, data_root)
    app.include_router(
        create_credential_router(credentials, erasure, cookie_secure=hosted.cookie_secure)
    )

    async def safe_validation_error(request, error):
        # FastAPI's default validation details can echo malformed password input.
        if request.url.path.startswith(("/api/auth/", "/api/account")):
            return JSONResponse({"detail": "登录参数不正确，请检查后重试。"}, status_code=422)
        return await request_validation_exception_handler(request, error)

    async def unlock_required_error(request, error: EpisodeUnlockRequiredError):
        return JSONResponse(
            {"detail": str(error.detail), "unlock_required": True},
            status_code=error.status_code,
        )

    app.add_exception_handler(RequestValidationError, safe_validation_error)
    app.add_exception_handler(EpisodeUnlockRequiredError, unlock_required_error)
    # Added first so they run inside RequireSession, which sets the acting user; the
    # visibility gate runs before the access gate, so a private episode stays a 404.
    if episode_locked is not None:
        app.add_middleware(EpisodeAccessGate, locked=episode_locked)
    app.add_middleware(ProviderSettingsAdminGate)
    app.add_middleware(EpisodeVisibilityGate, database=database)
    app.add_middleware(RequireSession, service=service, public_read=public_read)
    return service


def install_credits(
    app: FastAPI,
    *,
    store: CreditsStore,
    service: CreditsService,
    episode_processed: Callable[[int], bool | None],
    episode_dependencies: tuple[object, ...] = (),
) -> None:
    app.include_router(
        create_credits_router(
            store,
            service,
            episode_processed=episode_processed,
            episode_dependencies=episode_dependencies,
        )
    )


def locked_episode_check(
    service: CreditsService,
    processed: Callable[[int], bool],
    *,
    sample_published: Callable[[int], bool] | None = None,
) -> Callable[[int], bool]:
    """Hosted: a processed episode the current user has neither processed nor unlocked.

    Published featured samples are free for every viewer, so they are never locked.
    """

    def locked(episode_id: int) -> bool:
        if sample_published is not None and sample_published(episode_id):
            return False
        return processed(episode_id) and not service.has_access(current_user_id(), episode_id)

    return locked


def credit_access_gate(
    service: CreditsService,
    *,
    sample_published: Callable[[int], bool] | None = None,
) -> Callable[[int], tuple[bool, int]]:
    """Hosted episode pages: is this processed episode still locked for the current user?"""

    def gate(episode_id: int) -> tuple[bool, int]:
        if sample_published is not None and sample_published(episode_id):
            return False, 0
        return not service.has_access(current_user_id(), episode_id), UNLOCK_COST

    return gate
