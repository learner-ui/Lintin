"""Backward-compatible import surface for the FastAPI application factory.

The implementation lives in :mod:`podcast_news_lab.api.app`.  This module is
kept intentionally small because older callers and tests still import the
factory and a handful of pure helpers from ``web_api``.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI

from podcast_news_lab.ai_provider import SecretStore
from podcast_news_lab.api.app import (
    ASK_RETRIEVAL_MODES,
    DEFAULT_DATA_ROOT,
    DEFAULT_DATABASE,
    PROJECT_ROOT,
)
from podcast_news_lab.api.app import create_app as _create_app
from podcast_news_lab.api.compatibility import AppCompatibility
from podcast_news_lab.api.http_errors import ai_provider_error_detail
from podcast_news_lab.episodes import (
    TRANSCRIPT_CLEANUP_MAX_CHARS,
    build_transcript_cleanup_batches,
    knowledge_content_sections,
)
from podcast_news_lab.episodes.knowledge_projection import (
    build_insights,
    build_knowledge_evidence_packet,
)
from podcast_news_lab.jobs import JobManager
from podcast_news_lab.knowledge_pipeline import KNOWLEDGE_MAP_CHUNK_MAX_CHARS
from podcast_news_lab.search.related import rank_related_episodes
from podcast_news_lab.transcript_entity_resolution import EntitySearch, ExaMcporterEntitySearch
from podcast_news_lab.transcript_text import (
    build_timed_transcript_sentences,
    parse_markdown_sections,
)
from podcast_news_lab.uploads import MAX_LOCAL_UPLOAD_BYTES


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
) -> FastAPI:
    """Create the application while honoring legacy pure-function patches.

    ``compatibility`` is primarily useful to the staged migration and is not a
    service locator: only deterministic projection/batch functions are allowed
    through it.  Normal callers should continue using the existing arguments.
    """

    compatibility = compatibility or AppCompatibility(
        rank_related_episodes=rank_related_episodes,
        build_timed_transcript_sentences=build_timed_transcript_sentences,
        build_transcript_cleanup_batches=build_transcript_cleanup_batches,
        knowledge_map_chunk_max_chars=KNOWLEDGE_MAP_CHUNK_MAX_CHARS,
    )
    return _create_app(
        database_path,
        data_root,
        secret_store=secret_store,
        asr_secret_store=asr_secret_store,
        ai_transport=ai_transport,
        ask_retrieval_mode=ask_retrieval_mode,
        asr_verification_audio_factory=asr_verification_audio_factory,
        asr_verification_adapter_factory=asr_verification_adapter_factory,
        asr_episode_adapter_factory=asr_episode_adapter_factory,
        asr_episode_submit=asr_episode_submit,
        entity_search=entity_search,
        compatibility=compatibility,
    )


__all__ = [
    "ASK_RETRIEVAL_MODES",
    "AppCompatibility",
    "DEFAULT_DATABASE",
    "DEFAULT_DATA_ROOT",
    "PROJECT_ROOT",
    "TRANSCRIPT_CLEANUP_MAX_CHARS",
    "MAX_LOCAL_UPLOAD_BYTES",
    "KNOWLEDGE_MAP_CHUNK_MAX_CHARS",
    "JobManager",
    "ai_provider_error_detail",
    "build_insights",
    "build_knowledge_evidence_packet",
    "build_timed_transcript_sentences",
    "build_transcript_cleanup_batches",
    "create_app",
    "knowledge_content_sections",
    "parse_markdown_sections",
    "rank_related_episodes",
]
