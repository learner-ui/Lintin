"""Discovery, transcript search, and grounded Ask composition."""

from __future__ import annotations

import os
from collections.abc import Callable, Sequence
from typing import Any

from fastapi import FastAPI

from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.ai_provider import SecretStore
from podcast_news_lab.api.composition.ai import AIComposition
from podcast_news_lab.api.composition.episodes import EpisodeComposition
from podcast_news_lab.ask import (
    AskService,
    LegacyCitationService,
    create_ask_router,
    grounded_extractive_answer,
    retrieval_candidate_citation,
)
from podcast_news_lab.ask.billing import BilledAskService
from podcast_news_lab.ask.guide import PodcastGuideService
from podcast_news_lab.ask.history_api import create_chat_history_router
from podcast_news_lab.ask.history_store import EpisodeChatHistoryStore
from podcast_news_lab.ask.legacy_citation_store import LegacyCitationStore
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.discovery import create_discovery_router
from podcast_news_lab.episodes import extract_outline
from podcast_news_lab.library.apple_search_service import AppleSearchService
from podcast_news_lab.presentation import plain_text, truncate_text
from podcast_news_lab.prompt_registry import get_prompt
from podcast_news_lab.search import (
    LegacySearchService,
    create_legacy_search_router,
    create_public_corpus_router,
    create_search_router,
)
from podcast_news_lab.search.pipeline import HybridRetrievalPipeline
from podcast_news_lab.search.preview_api import create_search_preview_router
from podcast_news_lab.search.preview_service import SearchPreviewService
from podcast_news_lab.search.sqlite_store import SQLiteSearchStore
from podcast_news_lab.transcript_text import parse_markdown_sections

ASK_RETRIEVAL_MODES = {"legacy", "shadow", "v2"}


def resolve_ask_retrieval_mode(requested_mode: str | None) -> str:
    mode = (
        requested_mode
        if requested_mode is not None
        else os.environ.get("PNLAB_ASK_RETRIEVAL_MODE", "legacy")
    ).strip().lower()
    if mode not in ASK_RETRIEVAL_MODES:
        raise ValueError("PNLAB_ASK_RETRIEVAL_MODE must be one of: legacy, shadow, v2")
    return mode


def install_search(
    app: FastAPI,
    *,
    database: Database,
    processing_config: AppConfig,
    retrieval_mode: str,
    episodes: EpisodeComposition,
    ai: AIComposition,
    secret_store: SecretStore,
    credits: CreditsService | None = None,
    episode_locked: Callable[[int], bool] | None = None,
    hosted: bool = False,
    episode_dependencies: Sequence[Any] = (),
) -> None:
    search_store = SQLiteSearchStore(database)
    search_pipeline = HybridRetrievalPipeline(
        lexical_retriever=search_store,
        audit_store=search_store,
    )
    app.include_router(create_discovery_router(database))
    app.include_router(create_search_router(database))
    app.include_router(create_public_corpus_router(database, processing_config, hosted=hosted))

    legacy_citations = LegacyCitationService(
        LegacyCitationStore(database),
        corrected_path=episodes.persistence.detail_corrected_path,
        extract_outline=extract_outline,
        parse_markdown_sections=parse_markdown_sections,
        truncate_text=truncate_text,
    )
    legacy_search = LegacySearchService(
        database,
        search_segments=legacy_citations.search_segments,
        plain_text=plain_text,
        truncate_text=truncate_text,
    )
    app.include_router(create_legacy_search_router(legacy_search))
    app.include_router(create_search_preview_router(SearchPreviewService(database)))
    ask_service = AskService(
        pipeline=search_pipeline,
        retrieval_mode=retrieval_mode,
        legacy_citations=legacy_citations.search,
        episode_context_citations=legacy_citations.episode_context_citations,
        provider_loader=ai.compatibility.profile,
        secret_loader=secret_store.get,
        prompt_loader=get_prompt,
        run_ai=ai.compatibility.run,
        candidate_to_citation=retrieval_candidate_citation,
        grounded_answer=grounded_extractive_answer,
        transcript_context_loader=episodes.detail_service.transcript_context,
        guide=PodcastGuideService(
            prompt_loader=get_prompt,
            run_ai=ai.compatibility.run,
            search_local=lambda query: legacy_search.global_search(query=query, limit=20)[
                "episodes"
            ],
            search_directory=lambda query: AppleSearchService(database).search_content(
                query=query, country="cn", podcast_limit=5, episode_limit=20
            )["episodes"],
        ),
    )
    app.include_router(create_ask_router(BilledAskService(ask_service, credits, episode_locked)))
    app.include_router(
        create_chat_history_router(EpisodeChatHistoryStore(database)),
        dependencies=list(episode_dependencies),
    )
