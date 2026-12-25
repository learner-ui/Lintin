"""Guest preview composition: the public read surface and its session-gate matcher."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import FastAPI

from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.api.composition.episodes import EpisodeComposition
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.presentation import plain_text
from podcast_news_lab.public_view import PublicViewService, create_public_router
from podcast_news_lab.public_view.api import create_sample_admin_router, public_error_handlers


def install_public_view(
    app: FastAPI,
    *,
    database: Database,
    episodes: EpisodeComposition,
    persistence: EpisodePersistence,
    hosted: HostedAccountsConfig,
) -> PublicViewService:
    """Mount ``/api/public/*`` and the admin sample switch for hosted deployments."""

    service = PublicViewService(
        database,
        discovery=SQLiteDiscoveryStore(database),
        persistence=persistence,
        detail_service=episodes.detail_service,
        plain_text=plain_text,
        clock=lambda: datetime.now(UTC).isoformat(),
        self_signup=hosted.self_signup,
        signup_initial_credits=hosted.signup_initial_credits,
    )
    app.include_router(create_public_router(service))
    app.include_router(create_sample_admin_router(service))
    public_error_handlers(app)
    return service
