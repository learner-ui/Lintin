"""Episode read models, AI workflows, media, and processing composition."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from podcast_news_lab.accounts.ai_feature_billing import AIFeatureMeter, BilledAIFeature
from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.api.compatibility import (
    AppCompatibility,
    EpisodePersistenceCompatibility,
)
from podcast_news_lab.api.composition.ai import AIComposition
from podcast_news_lab.api.composition.asr import ASRComposition
from podcast_news_lab.api.http_errors import ai_provider_error_detail
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.download.integrity import sha256_file
from podcast_news_lab.episodes import (
    EpisodeAIService,
    EpisodeCleanupService,
    EpisodeDetailService,
    EpisodeKnowledgeService,
    EpisodeListService,
    EpisodeMediaService,
    EpisodeProcessingService,
    EpisodeReviewService,
    EpisodeStateService,
    EpisodeSummaryService,
    EpisodeTranslationService,
    build_transcript_cleanup_batches,
    create_episode_ai_processing_router,
    create_episode_ai_router,
    create_episode_detail_router,
    create_episode_list_router,
    create_episode_media_router,
    create_episode_processing_router,
    create_episode_state_router,
    create_episode_summary_router,
    create_episode_translation_router,
    extract_outline,
    transcript_cleanup_glossary,
)
from podcast_news_lab.episodes.knowledge_projection import build_insights
from podcast_news_lab.episodes.persistence import EpisodePersistence
from podcast_news_lab.episodes.playback_diagnostics import PlaybackDiagnostics
from podcast_news_lab.episodes.playback_diagnostics_api import create_playback_diagnostics_router
from podcast_news_lab.episodes.review_projection import build_review_snippets
from podcast_news_lab.episodes.transcript_projection import (
    build_segment_transcript_sentences,
    load_speaker_diarization,
)
from podcast_news_lab.feeds.external import youtube_video_id
from podcast_news_lab.knowledge_pipeline import KNOWLEDGE_MAP_CHUNK_MAX_CHARS
from podcast_news_lab.presentation import (
    load_canonical_display_segments,
    plain_text,
    sanitize_show_notes,
    truncate_text,
)
from podcast_news_lab.presentation.transcript_alignment_cache import (
    cached_timed_transcript_sentences,
)
from podcast_news_lab.presentation.transcript_display import load_canonical_words
from podcast_news_lab.prompt_registry import (
    episode_knowledge_language_instructions,
    get_prompt,
    transcript_cleanup_language_instructions,
)
from podcast_news_lab.search.related import rank_related_episodes
from podcast_news_lab.search.related_cache import cached_rank_related_episodes
from podcast_news_lab.transcript_cleanup_rules import detect_transcript_language
from podcast_news_lab.transcript_entity_resolution import EntitySearch, ExaMcporterEntitySearch
from podcast_news_lab.transcript_publication import TranscriptPublicationStore
from podcast_news_lab.transcript_text import (
    build_timed_transcript_sentences,
    parse_markdown_sections,
)


@dataclass(frozen=True)
class EpisodeComposition:
    """Episode boundaries required by Search and Library composition."""

    persistence: EpisodePersistenceCompatibility
    detail_service: EpisodeDetailService


def install_episodes(
    app: FastAPI,
    *,
    database: Database,
    data_root: Path,
    compatibility: AppCompatibility,
    ai: AIComposition,
    asr: ASRComposition,
    entity_search: EntitySearch | ExaMcporterEntitySearch | None,
    launch_job,
    active_job,
    credits: CreditsService | None = None,
    access_gate=None,
    # Hosted only: per-use AI features are charged (ADR 0001 §7).
    ai_feature_credits: CreditsService | None = None,
    episode_dependencies: Sequence[Any] = (),
    unlocked_dependencies: Sequence[Any] = (),
) -> EpisodeComposition:
    episode_persistence = EpisodePersistence(database, data_root)
    persistence = EpisodePersistenceCompatibility(episode_persistence)
    related_episode_ranker = compatibility.rank_related_episodes or rank_related_episodes
    if related_episode_ranker is rank_related_episodes:
        related_episode_ranker = cached_rank_related_episodes
    timed_sentence_builder = (
        compatibility.build_timed_transcript_sentences or build_timed_transcript_sentences
    )
    if timed_sentence_builder is build_timed_transcript_sentences:
        timed_sentence_builder = cached_timed_transcript_sentences
    cleanup_batch_builder = (
        compatibility.build_transcript_cleanup_batches or build_transcript_cleanup_batches
    )
    map_chunk_limit = (
        compatibility.knowledge_map_chunk_max_chars
        if compatibility.knowledge_map_chunk_max_chars is not None
        else KNOWLEDGE_MAP_CHUNK_MAX_CHARS
    )
    entity_search_provider = entity_search or ExaMcporterEntitySearch()
    entity_search_fn = getattr(entity_search_provider, "search", entity_search_provider)

    def transcript_words(episode_id: int) -> list[dict]:
        artifact = persistence.artifact(episode_id, "transcript_canonical")
        return load_canonical_words(Path(str(artifact["path"])) if artifact else None)

    episode_list_service = EpisodeListService(
        database,
        plain_text=plain_text,
        truncate_text=truncate_text,
        youtube_video_id=youtube_video_id,
        corrected_available=lambda episode_id: (
            persistence.detail_corrected_path(episode_id) is not None
        ),
        corrected_file_exists=persistence.corrected_file_exists,
        now=now_iso,
    )
    app.include_router(
        create_episode_list_router(
            episode_list_service,
            episode_dependencies=episode_dependencies,
        )
    )

    detail_service = EpisodeDetailService(
        database,
        episode_loader=persistence.episode_row,
        speaker_name_evidence=episode_persistence.speaker_name_evidence,
        corrected_path=persistence.detail_corrected_path,
        artifact_loader=persistence.artifact,
        latest_ai_output=persistence.latest_ai_output,
        public_ai_settings=lambda: ai.provider_service.public_profile(cached_presence=True),
        public_ai_providers=lambda: ai.provider_service.list_profiles(cached_presence=True),
        build_insights=build_insights,
        parse_markdown_sections=parse_markdown_sections,
        load_speaker_diarization=lambda episode_id, audio_sha256: load_speaker_diarization(
            data_root, episode_id, audio_sha256
        ),
        load_canonical_display_segments=load_canonical_display_segments,
        load_canonical_words=load_canonical_words,
        build_segment_transcript_sentences=build_segment_transcript_sentences,
        build_timed_transcript_sentences=timed_sentence_builder,
        rank_related_episodes=related_episode_ranker,
        plain_text=plain_text,
        sanitize_show_notes=sanitize_show_notes,
        truncate_text=truncate_text,
        youtube_video_id=youtube_video_id,
        sha256_file=sha256_file,
        access_gate=access_gate,
        data_root=data_root,
    )
    app.include_router(
        create_episode_detail_router(
            detail_service,
            episode_dependencies=episode_dependencies,
            unlocked_dependencies=unlocked_dependencies,
        )
    )

    knowledge_service = EpisodeKnowledgeService(
        database,
        data_root,
        episode_loader=persistence.episode_row,
        corrected_path=persistence.corrected_path,
        configured_provider=ai.compatibility.configured,
        get_prompt=get_prompt,
        run_ai=ai.compatibility.run,
        detect_language=detect_transcript_language,
        language_instructions=episode_knowledge_language_instructions,
        plain_text=plain_text,
        transcript_segments=persistence.transcript_segments,
        map_chunk_max_chars=lambda: map_chunk_limit,
        reusable_runs=ai.run_store.find_succeeded_by_input,
        spine_for_gemini=True,
        podcast_editorial_hint=episode_persistence.podcast_editorial_hint,
    )
    review_service = EpisodeReviewService(
        episode_loader=persistence.episode_row,
        corrected_path=persistence.corrected_path,
        extract_outline=extract_outline,
        review_snippets=lambda episode_id, sections, outline: build_review_snippets(
            database,
            episode_id,
            sections,
            outline,
            truncate_text=truncate_text,
        ),
        get_prompt=get_prompt,
        run_ai=ai.compatibility.run,
        detect_language=detect_transcript_language,
        plain_text=plain_text,
        source_digest=sha256_file,
    )
    cleanup_service = EpisodeCleanupService(
        data_root,
        transcript_publication=TranscriptPublicationStore(database),
        episode_loader=persistence.episode_row,
        transcript_segments=persistence.transcript_segments,
        raw_corrected_path=persistence.raw_corrected_path,
        transcript_words=transcript_words,
        provider_loader=ai.compatibility.profile,
        reusable_runs=ai.run_store.find_succeeded_by_input,
        build_batches=cleanup_batch_builder,
        glossary_builder=transcript_cleanup_glossary,
        get_prompt=get_prompt,
        run_ai=ai.compatibility.run,
        detect_language=detect_transcript_language,
        language_instructions=transcript_cleanup_language_instructions,
        plain_text=plain_text,
        source_digest=sha256_file,
        entity_search=entity_search_fn,
    )
    summary_service = EpisodeSummaryService(
        episode_loader=persistence.episode_row,
        corrected_path=persistence.corrected_path,
        configured_provider=ai.compatibility.configured,
        get_prompt=get_prompt,
        run_ai=ai.compatibility.run,
        detect_language=detect_transcript_language,
        plain_text=plain_text,
        source_digest=sha256_file,
        reusable_runs=ai.run_store.find_succeeded_by_input,
    )
    episode_ai_service = EpisodeAIService(
        knowledge=knowledge_service,
        review=review_service,
        cleanup=cleanup_service,
    )
    processing_service = EpisodeProcessingService(
        database,
        asr.provider_store,
        asr.episode_processing,
        asr.run_store,
        episode_ai_service,
        active_ai_provider=ai.provider_service.internal_profile,
        validate_ai_provider=lambda provider_id: ai.provider_service.configured(
            provider_id=provider_id
        ),
        launch_job=launch_job,
        active_job=active_job,
        has_source_transcript=persistence.has_source_transcript,
        transcript_segments=persistence.transcript_segments,
        credits=credits,
    )
    media_service = EpisodeMediaService(
        artifact=persistence.artifact,
        episode_loader=persistence.episode_row,
        artifact_file=persistence.artifact_file,
        corrected_path=persistence.corrected_path,
    )
    def _reading_ready(episode_id: int) -> bool:
        with database.read_session():
            return (
                persistence.detail_corrected_path(episode_id) is not None
                and persistence.latest_ai_output(episode_id, "knowledge") is not None
            )

    state_service = EpisodeStateService(
        database,
        episode_loader=persistence.episode_row,
        reading_ready=_reading_ready,
    )
    translation_service = EpisodeTranslationService(
        database,
        episode_detail=detail_service.get,
        episode_exists=persistence.episode_row,
        get_prompt=get_prompt,
        run_ai=ai.compatibility.run,
        provider_profile=ai.compatibility.profile,
    )
    ep_deps = list(episode_dependencies)
    ep_unlocked_deps = [*ep_deps, *unlocked_dependencies]
    app.include_router(
        create_episode_translation_router(
            translation_service
            if ai_feature_credits is None
            else BilledAIFeature(
                translation_service,
                method="translate",
                meter=AIFeatureMeter(ai_feature_credits, feature="translation", title="单集翻译"),
            ),
            provider_error_detail=ai_provider_error_detail,
        ),
        dependencies=ep_unlocked_deps,
    )
    app.include_router(
        create_episode_media_router(
            media_service,
            episode_dependencies=episode_dependencies,
            unlocked_dependencies=unlocked_dependencies,
        )
    )
    app.include_router(create_episode_state_router(state_service), dependencies=ep_deps)
    app.include_router(create_playback_diagnostics_router(PlaybackDiagnostics()))
    app.include_router(
        create_episode_ai_router(
            episode_ai_service,
            provider_error_detail=ai_provider_error_detail,
        ),
        dependencies=ep_deps,
    )
    app.include_router(
        create_episode_summary_router(
            summary_service,
            provider_error_detail=ai_provider_error_detail,
        ),
        dependencies=ep_deps,
    )
    app.include_router(create_episode_processing_router(processing_service), dependencies=ep_deps)
    app.include_router(
        create_episode_ai_processing_router(processing_service),
        dependencies=ep_unlocked_deps,
    )
    return EpisodeComposition(persistence=persistence, detail_service=detail_service)
