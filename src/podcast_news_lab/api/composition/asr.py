"""ASR provider, run audit, and episode-processing composition."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from fastapi import FastAPI

from podcast_news_lab.ai_provider import SecretStore
from podcast_news_lab.asr.api import create_asr_provider_router
from podcast_news_lab.asr.episode_processing import ASREpisodeProcessingService
from podcast_news_lab.asr.pool_monitor import ASRPoolMonitor
from podcast_news_lab.asr.pool_monitor_api import create_pool_monitor_router
from podcast_news_lab.asr.provider_store import ASRProviderStore
from podcast_news_lab.asr.run_api import create_asr_run_router
from podcast_news_lab.asr.run_store import ASRRunStore
from podcast_news_lab.asr.verification import ASRVerificationService
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database


@dataclass(frozen=True)
class ASRComposition:
    """ASR-domain boundaries consumed by Episode processing."""

    provider_store: ASRProviderStore
    run_store: ASRRunStore
    episode_processing: ASREpisodeProcessingService


def install_asr(
    app: FastAPI,
    *,
    database: Database,
    secret_store: SecretStore,
    processing_config: AppConfig,
    submit: Callable[[Callable[[], None]], Any],
    verification_audio_factory: Callable[..., Any] | None = None,
    verification_adapter_factory: Callable[..., Any] | None = None,
    episode_adapter_factory: Callable[..., Any] | None = None,
    on_episode_finished: Callable[[int], object] | None = None,
    pool_monitor: ASRPoolMonitor | None = None,
    episode_dependencies: Sequence[Any] = (),
    unlocked_dependencies: Sequence[Any] = (),
) -> ASRComposition:
    provider_store = ASRProviderStore(database, secret_store)
    run_store = ASRRunStore(database)
    episode_options: dict[str, Any] = {}
    if episode_adapter_factory is not None:
        episode_options["adapter_factory"] = episode_adapter_factory
    episode_processing = ASREpisodeProcessingService(
        database,
        provider_store,
        run_store,
        processing_config,
        submit=submit,
        on_finished=on_episode_finished,
        **episode_options,
    )

    verification_options: dict[str, Any] = {}
    if verification_audio_factory is not None:
        verification_options["audio_factory"] = verification_audio_factory
    if verification_adapter_factory is not None:
        verification_options["adapter_factory"] = verification_adapter_factory
    verification = ASRVerificationService(
        provider_store,
        run_store,
        **verification_options,
    )
    app.include_router(create_asr_provider_router(provider_store, run_store, verification))
    app.include_router(
        create_asr_run_router(run_store),
        dependencies=[*episode_dependencies, *unlocked_dependencies],
    )
    app.include_router(create_pool_monitor_router(pool_monitor or ASRPoolMonitor()))
    return ASRComposition(
        provider_store=provider_store,
        run_store=run_store,
        episode_processing=episode_processing,
    )
