"""AI provider and audited-run composition."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import httpx
from fastapi import FastAPI

from podcast_news_lab.ai import (
    AIProviderService,
    AIProviderStore,
    AIRunService,
    AIRunStore,
    create_ai_provider_router,
    create_ai_run_router,
)
from podcast_news_lab.ai.compatibility import AICompatibilityBoundary
from podcast_news_lab.ai.provider_key_api import create_ai_provider_key_router
from podcast_news_lab.ai_provider import SecretStore
from podcast_news_lab.db import Database


@dataclass(frozen=True)
class AIComposition:
    """AI-domain boundaries consumed by Episode and Ask composition."""

    provider_service: AIProviderService
    run_service: AIRunService
    run_store: AIRunStore
    compatibility: AICompatibilityBoundary


def install_ai(
    app: FastAPI,
    *,
    database: Database,
    data_root: Path,
    secret_store: SecretStore,
    transport: httpx.BaseTransport | None,
) -> AIComposition:
    provider_service = AIProviderService(
        AIProviderStore(database),
        secret_store,
        transport=transport,
    )
    run_store = AIRunStore(database)
    run_service = AIRunService(
        run_store,
        provider_service,
        data_root,
        transport=transport,
    )
    app.include_router(create_ai_provider_router(provider_service, run_service))
    app.include_router(create_ai_provider_key_router(provider_service))
    app.include_router(create_ai_run_router(run_service))
    return AIComposition(
        provider_service=provider_service,
        run_service=run_service,
        run_store=run_store,
        compatibility=AICompatibilityBoundary(provider_service, run_service),
    )
