from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from podcast_news_lab.accounts.actor import submit_task_in_context
from podcast_news_lab.accounts.api import (
    episode_unlocked_dependency,
    episode_visibility_dependency,
)
from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.accounts.credits_store import CreditsStore
from podcast_news_lab.ai_provider import SecretStore
from podcast_news_lab.api.compatibility import AppCompatibility
from podcast_news_lab.api.composition.accounts import (
    HostedAccountsConfig,
    credit_access_gate,
    install_accounts,
    install_credits,
    locked_episode_check,
)
from podcast_news_lab.api.composition.ai import install_ai
from podcast_news_lab.api.composition.asr import install_asr
from podcast_news_lab.api.composition.episodes import install_episodes
from podcast_news_lab.api.composition.library import install_library
from podcast_news_lab.api.composition.public import install_public_view
from podcast_news_lab.api.composition.search import ASK_RETRIEVAL_MODES as ASK_RETRIEVAL_MODES
from podcast_news_lab.api.composition.search import install_search, resolve_ask_retrieval_mode
from podcast_news_lab.api.composition.system import install_system
from podcast_news_lab.api.lifecycle import create_lifespan
from podcast_news_lab.api.runtime import create_runtime
from podcast_news_lab.api.safe_gzip import SafeAPIGZipMiddleware
from podcast_news_lab.asr.pool_monitor import ASRPoolMonitor
from podcast_news_lab.download.retention import TransientAudioRetention
from podcast_news_lab.episodes.persistence import EpisodeNotFoundError, EpisodePersistence
from podcast_news_lab.public_view import PublicViewStore
from podcast_news_lab.public_view.access import is_public_read
from podcast_news_lab.transcript_entity_resolution import EntitySearch, ExaMcporterEntitySearch
from podcast_news_lab.uploads import (
    MAX_LOCAL_UPLOAD_BYTES,  # noqa: F401 - legacy import compatibility
)

# ``app.py`` lives one package directory deeper than the legacy ``web_api.py``
# entrypoint (``src/podcast_news_lab/api``).  Keep the runtime defaults rooted
# at the repository, not at ``src/``; otherwise the ASGI process silently opens
# a second empty ``src/data`` database instead of the user's library.
PROJECT_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_DATABASE = PROJECT_ROOT / "data" / "podcast-news-lab.sqlite3"
DEFAULT_DATA_ROOT = PROJECT_ROOT / "data"


def create_app(
    database_path: Path = DEFAULT_DATABASE,
    data_root: Path = DEFAULT_DATA_ROOT,
    *,
    secret_store: SecretStore | None = None,
    asr_secret_store: SecretStore | None = None,
    ai_transport: httpx.BaseTransport | None = None,
    ask_retrieval_mode: str | None = None,
    asr_verification_audio_factory: Callable[..., Any] | None = None,
    asr_verification_adapter_factory: Callable[..., Any] | None = None,
    asr_episode_adapter_factory: Callable[..., Any] | None = None,
    asr_episode_submit: Callable[[Callable[[], None]], Any] | None = None,
    entity_search: EntitySearch | ExaMcporterEntitySearch | None = None,
    compatibility: AppCompatibility | None = None,
    hosted_accounts: HostedAccountsConfig | None = None,
    asr_pool_monitor: ASRPoolMonitor | None = None,
) -> FastAPI:
    compatibility = compatibility or AppCompatibility()
    resolved_ask_retrieval_mode = resolve_ask_retrieval_mode(ask_retrieval_mode)
    runtime = create_runtime(
        database_path,
        data_root,
        project_root=PROJECT_ROOT,
        secret_store=secret_store,
        asr_secret_store=asr_secret_store,
    )
    database_path = runtime.database_path
    data_root = runtime.data_root
    database = runtime.database
    jobs = runtime.jobs
    secret_store = runtime.secret_store
    asr_secret_store = runtime.asr_secret_store
    processing_config = runtime.processing_config

    # A public server publishes no API map; the local app keeps its docs.
    hosted = hosted_accounts is not None
    app = FastAPI(
        title="声动播客知识库 API",
        version="0.2.0",
        description="Local-first podcast library, faithful transcript and knowledge API.",
        lifespan=create_lifespan([runtime.close]),
        docs_url=None if hosted else "/docs",
        redoc_url=None if hosted else "/redoc",
        openapi_url=None if hosted else "/openapi.json",
    )
    app.state.job_manager = jobs
    credits_store = CreditsStore(database)
    credits = CreditsService(credits_store)
    persistence = EpisodePersistence(database, data_root)
    # Published featured samples are free content for every viewer (guest and member),
    # so the unlock checks consult the publication table first (ADR 0001 游客预览).
    public_samples = PublicViewStore(database) if hosted_accounts is not None else None
    sample_published = public_samples.sample_published if public_samples is not None else None
    episode_locked = (
        locked_episode_check(
            credits, persistence.has_processed_content, sample_published=sample_published
        )
        if hosted_accounts is not None
        else None
    )
    # Installed before CORS so CORS stays the outermost middleware.
    install_accounts(
        app,
        database=database,
        data_root=data_root,
        hosted=hosted_accounts,
        episode_locked=episode_locked,
        public_read=is_public_read if hosted_accounts is not None else None,
    )
    audio_release = (
        TransientAudioRetention(database, data_root).release
        if hosted_accounts is not None
        else None
    )

    def on_episode_finished(episode_id: int) -> None:
        # Hosted servers keep no audio after processing; the local app keeps its library.
        if audio_release is not None:
            audio_release(episode_id)
        # A transcription that ended without a result gives its credits back.
        credits.settle(episode_id=episode_id)

    app.add_middleware(SafeAPIGZipMiddleware, minimum_size=1024, compresslevel=5)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:3000",
            "http://127.0.0.1:3000",
            "http://localhost:3001",
            "http://127.0.0.1:3001",
        ],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    episode_visible_deps: tuple[Any, ...] = (
        (Depends(episode_visibility_dependency(database)),)
        if hosted_accounts is not None
        else ()
    )
    episode_unlocked_deps: tuple[Any, ...] = (
        (Depends(episode_unlocked_dependency(episode_locked)),)
        if hosted_accounts is not None and episode_locked is not None
        else ()
    )
    install_system(
        app,
        database=database,
        data_root=data_root,
        project_root=PROJECT_ROOT,
        jobs=jobs,
        hosted=hosted_accounts is not None,
        upload_retention_days=(
            hosted_accounts.upload_retention_days if hosted_accounts is not None else None
        ),
        episode_dependencies=episode_visible_deps,
    )
    asr = install_asr(
        app,
        database=database,
        secret_store=asr_secret_store,
        processing_config=processing_config,
        submit=submit_task_in_context(asr_episode_submit or jobs.processing_executor.submit),
        verification_audio_factory=asr_verification_audio_factory,
        verification_adapter_factory=asr_verification_adapter_factory,
        episode_adapter_factory=asr_episode_adapter_factory,
        on_episode_finished=on_episode_finished,
        pool_monitor=asr_pool_monitor,
        episode_dependencies=episode_visible_deps,
        unlocked_dependencies=episode_unlocked_deps,
    )
    ai = install_ai(
        app,
        database=database,
        data_root=data_root,
        secret_store=secret_store,
        transport=ai_transport,
    )

    episodes = install_episodes(
        app,
        database=database,
        data_root=data_root,
        compatibility=compatibility,
        ai=ai,
        asr=asr,
        entity_search=entity_search,
        launch_job=jobs.launch,
        active_job=jobs.store.active_episode_job,
        credits=credits,
        # Hosted users unlock episodes someone else processed (ADR 0001 §7).
        access_gate=(
            credit_access_gate(credits, sample_published=sample_published)
            if hosted_accounts is not None
            else None
        ),
        ai_feature_credits=credits if hosted_accounts is not None else None,
        episode_dependencies=episode_visible_deps,
        unlocked_dependencies=episode_unlocked_deps,
    )

    def episode_processed(episode_id: int) -> bool | None:
        try:
            persistence.episode_row(episode_id)
        except EpisodeNotFoundError:
            return None
        return persistence.has_source_transcript(episode_id)

    install_credits(
        app,
        store=credits_store,
        service=credits,
        episode_processed=episode_processed,
        episode_dependencies=episode_visible_deps,
    )

    install_library(
        app,
        database=database,
        data_root=data_root,
        project_root=PROJECT_ROOT,
        launch_job=jobs.launch,
        episodes=episodes,
        ai=ai,
        hosted=hosted_accounts is not None,
        ai_feature_credits=credits if hosted_accounts is not None else None,
        episode_dependencies=episode_visible_deps,
        unlocked_dependencies=episode_unlocked_deps,
    )
    install_search(
        app,
        database=database,
        processing_config=processing_config,
        retrieval_mode=resolved_ask_retrieval_mode,
        episodes=episodes,
        ai=ai,
        secret_store=secret_store,
        credits=credits,
        episode_locked=episode_locked,
        hosted=hosted_accounts is not None,
        episode_dependencies=episode_visible_deps,
    )
    if hosted_accounts is not None and public_samples is not None:
        # Guest preview surface: mounted last, matched by RequireSession's allowlist.
        install_public_view(
            app,
            database=database,
            episodes=episodes,
            persistence=persistence,
            hosted=hosted_accounts,
        )

    return app
