"""Podcast, list, highlight, and clip composition."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from podcast_news_lab.accounts.ai_feature_billing import AIFeatureMeter, BilledAIFeature
from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.api.composition.ai import AIComposition
from podcast_news_lab.api.composition.episodes import EpisodeComposition
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.download.integrity import probe_audio
from podcast_news_lab.library import (
    AppleCatalogService,
    AppleSearchService,
    ClipService,
    HighlightService,
    ListService,
    PodcastCatalogService,
    PodcastService,
    create_apple_catalog_router,
    create_apple_search_router,
    create_clip_router,
    create_highlight_router,
    create_list_router,
    create_podcast_catalog_router,
    create_podcast_router,
)
from podcast_news_lab.library.catalog_history_api import create_catalog_history_router
from podcast_news_lab.library.catalog_history_service import CatalogHistoryService
from podcast_news_lab.library.catalog_history_store import CatalogHistoryStore
from podcast_news_lab.library.clip_boundary_api import create_clip_boundary_router
from podcast_news_lab.library.clip_boundary_service import ClipBoundaryService
from podcast_news_lab.library.clip_creation_service import ClipCreationService
from podcast_news_lab.library.clip_share_api import create_clip_share_router
from podcast_news_lab.library.clip_share_service import ClipShareService
from podcast_news_lab.library.clip_stream import StreamedClipMedia
from podcast_news_lab.library.clip_summary_api import create_clip_summary_router
from podcast_news_lab.library.clip_summary_service import ClipSummaryService
from podcast_news_lab.library.clip_summary_store import ClipSummaryStore
from podcast_news_lab.library.directory_descriptions import DirectoryDescriptions
from podcast_news_lab.library.feed_preview_api import create_feed_preview_router
from podcast_news_lab.library.feed_preview_service import FeedPreviewService
from podcast_news_lab.library.list_share_api import create_list_share_router
from podcast_news_lab.library.list_share_service import ListShareService
from podcast_news_lab.library.list_share_store import ListShareStore
from podcast_news_lab.library.share_store import LibraryShareStore
from podcast_news_lab.presentation import plain_text, truncate_text


def install_library(
    app: FastAPI,
    *,
    database: Database,
    data_root: Path,
    project_root: Path,
    launch_job: Callable[..., Any],
    episodes: EpisodeComposition,
    ai: AIComposition,
    hosted: bool = False,
    # Hosted only: AI clip ranges and clip summaries cost 1 credit each (ADR 0001 §7).
    ai_feature_credits: CreditsService | None = None,
    episode_dependencies: Sequence[Any] = (),
    unlocked_dependencies: Sequence[Any] = (),
) -> None:
    app.include_router(
        create_catalog_history_router(CatalogHistoryService(CatalogHistoryStore(database)))
    )
    podcast_service = PodcastService(database, now=now_iso)
    apple_catalog_service = AppleCatalogService(database)
    podcast_catalog_service = PodcastCatalogService(
        database,
        launch_job=launch_job,
        project_root=project_root,
        catalog_refresh=apple_catalog_service.refresh_existing,
    )
    app.include_router(
        create_apple_search_router(
            AppleSearchService(database, describe=DirectoryDescriptions().describe)
        )
    )
    app.include_router(create_apple_catalog_router(apple_catalog_service))
    app.include_router(create_podcast_catalog_router(podcast_catalog_service))
    app.include_router(create_feed_preview_router(FeedPreviewService()))
    app.include_router(create_podcast_router(podcast_service))

    list_service = ListService(
        database,
        now=now_iso,
        plain_text=plain_text,
        truncate_text=truncate_text,
        corrected_available=lambda episode_id: (
            episodes.persistence.detail_corrected_path(episode_id) is not None
        ),
        corrected_file_exists=episodes.persistence.corrected_file_exists,
    )
    app.include_router(
        create_list_router(list_service, episode_dependencies=episode_dependencies)
    )
    app.include_router(
        create_list_share_router(ListShareService(ListShareStore(database), list_service))
    )
    highlight_service = HighlightService(
        database,
        episode_loader=episodes.persistence.episode_row,
        now=now_iso,
    )
    app.include_router(create_highlight_router(highlight_service))
    clip_service = ClipService(
        database,
        data_root,
        artifact_loader=episodes.persistence.artifact,
        probe_audio=probe_audio,
        now=now_iso,
        transcript_loader=episodes.detail_service.transcript_context,
        streamed=(
            StreamedClipMedia(
                artifact_loader=episodes.persistence.artifact,
                episode_loader=episodes.persistence.episode_row,
                data_root=data_root,
            )
            if hosted
            else None
        ),
    )
    summaries = ClipSummaryService(
        ClipSummaryStore(database),
        clip_service.detail,
        ai.run_service,
        charge=(
            AIFeatureMeter(ai_feature_credits, feature="clip_summary", title="片段摘要")
            if ai_feature_credits is not None
            else None
        ),
    )
    boundaries = ClipBoundaryService(episodes.detail_service.transcript_context, ai.run_service)
    app.include_router(
        create_clip_boundary_router(
            boundaries
            if ai_feature_credits is None
            else BilledAIFeature(
                boundaries,
                method="plan",
                meter=AIFeatureMeter(ai_feature_credits, feature="clip_range", title="AI 选段"),
            )
        ),
        dependencies=[*episode_dependencies, *unlocked_dependencies],
    )
    app.include_router(
        create_clip_router(clip_service, ClipCreationService(clip_service, summaries))
    )
    app.include_router(create_clip_summary_router(summaries))
    app.include_router(
        create_clip_share_router(
            ClipShareService(LibraryShareStore(database, "clip"), clip_service)
        )
    )
