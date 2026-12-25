"""Application service for explicitly confirmed episode ASR processing."""

from __future__ import annotations

import os
from collections.abc import Callable, Mapping
from typing import Any

import httpx

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.credits_service import UNLOCK_COST, CreditsService
from podcast_news_lab.ai_provider import ProviderOutputLimit
from podcast_news_lab.asr.episode_processing import (
    ASREpisodeConfirmationRequired,
    ASREpisodeProcessingService,
)
from podcast_news_lab.asr.provider_store import ASRProviderStore
from podcast_news_lab.asr.run_store import ASRRunStore
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.ai_service import EpisodeAIService
from podcast_news_lab.episodes.knowledge_spine_service import EditorialStageExhausted


class EpisodeProcessingNotFound(LookupError):
    """Raised when an episode processing request targets an unknown episode."""


class EpisodeUnlockRequired(ValueError):
    """Someone already processed this episode; the user unlocks it instead of paying again."""

    status_code = 409


class EpisodeAIProcessingConflict(ValueError):
    """Raised when an AI-only retry cannot use the existing transcript."""

    status_code = 409


def _knowledge_retry_count(provider: Mapping[str, Any]) -> int:
    """A small, explicit retry budget for the knowledge stage: Gemini 2, other models 1.

    Only errors ``_is_retryable_knowledge_error`` accepts are retried: an answer that was not
    valid JSON or failed validation, or a connection that never opened. HTTP errors, which
    can follow paid upstream work, and missing configuration are not.
    """

    gemini = "gemini" in str(provider.get("model") or "").casefold()
    name, default = (
        ("PNLAB_GEMINI_KNOWLEDGE_RETRIES", 2) if gemini else ("PNLAB_KNOWLEDGE_RETRIES", 1)
    )
    try:
        value = int(os.environ.get(name, str(default)))
    except ValueError:
        return default
    return max(0, min(value, 2))


def _is_retryable_knowledge_error(error: Exception) -> bool:
    """Retry provider/JSON/validation failures, never missing configuration."""

    if isinstance(error, (EditorialStageExhausted, ProviderOutputLimit)):
        # An output-token stop recurs at the same place on the same request.
        return False
    message = str(error).casefold()
    if isinstance(error, httpx.HTTPStatusError):
        # Even gateway errors can arrive after upstream accepted paid work.
        return False
    if isinstance(error, httpx.TransportError):
        # Only a connection that never opened can safely be retried here.
        return isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout)) and not any(
            marker in message for marker in ("certificate", "wrong_version_number", "ssl")
        )
    permanent_markers = (
        "api key",
        "provider is disabled",
        "provider profile",
        "url is required",
        "choose an ai provider model",
        "requires an existing",
        "episode not found",
        "certificate_verify_failed",
        "wrong_version_number",
        "certificate verify failed",
        "unauthorized",
        "invalid api key",
    )
    return not any(marker in message for marker in permanent_markers)


class EpisodeProcessingService:
    """Coordinate episode ASR startup and optional post-processing.

    The ASR provider service remains the owner of confirmation, identity,
    scheduling, and publication semantics.  This service owns the HTTP use
    case's cross-domain checks and connects the optional cleanup/knowledge
    pipeline without making routers call one another.
    """

    def __init__(
        self,
        database: Database,
        asr_provider_store: ASRProviderStore,
        asr_service: ASREpisodeProcessingService,
        asr_run_store: ASRRunStore,
        episode_ai_service: EpisodeAIService,
        *,
        active_ai_provider: Callable[[], Mapping[str, Any]],
        validate_ai_provider: Callable[[int], Any],
        launch_job: Callable[..., str],
        active_job: Callable[[int, str], Mapping[str, Any] | None],
        has_source_transcript: Callable[[int], bool],
        transcript_segments: Callable[[int], list[dict[str, Any]]],
        credits: CreditsService | None = None,
    ) -> None:
        self.database = database
        self.asr_provider_store = asr_provider_store
        self.asr_service = asr_service
        self.asr_run_store = asr_run_store
        self.episode_ai_service = episode_ai_service
        self.active_ai_provider = active_ai_provider
        self.validate_ai_provider = validate_ai_provider
        self.launch_job = launch_job
        self.active_job = active_job
        self.has_source_transcript = has_source_transcript
        self.transcript_segments = transcript_segments
        self.credits = credits

    def start(
        self,
        episode_id: int,
        *,
        mode: str,
        include_ai: bool,
        provider_id: int | None,
        asr_profile_id: int,
        confirm_asr: bool,
        confirmation_id: str,
    ) -> dict[str, Any]:
        if not confirm_asr:
            raise ASREpisodeConfirmationRequired(
                "Episode ASR requires explicit confirmation of audio processing"
            )

        rows = self.database.episode_rows([episode_id])
        if not rows:
            raise EpisodeProcessingNotFound("Episode not found")
        episode_row = rows[0]
        if (
            self.credits is not None
            and self.has_source_transcript(episode_id)
            and not self.credits.has_access(current_user_id(), episode_id)
        ):
            # Someone already processed it: unlock instead of paying for it again.
            raise EpisodeUnlockRequired(f"这期节目已有人处理完成，解锁需要 {UNLOCK_COST} 积分。")

        post_processor: Callable[[], None] | None = None
        asr_profile = self.asr_provider_store.get_profile(asr_profile_id)
        if "episode_processing" not in asr_profile["active_for_tasks"]:
            raise ValueError(
                "ASR profile is not assigned to episode processing in Developer settings"
            )

        if include_ai:
            active_ai_provider = self.active_ai_provider()
            if provider_id != int(active_ai_provider["id"]):
                raise ValueError("AI provider must match the current Developer profile")
            self.validate_ai_provider(int(active_ai_provider["id"]))

            def generate_ai_pipeline() -> None:
                self.episode_ai_service.generate(
                    episode_id,
                    task="cleanup",
                    provider_id=int(active_ai_provider["id"]),
                )
                self._generate_gemini_knowledge_with_retry(
                    episode_id,
                    provider_id=int(active_ai_provider["id"]),
                    provider=active_ai_provider,
                )

            post_processor = generate_ai_pipeline

        # Only the request that starts a new transcription pays for it; joining a run already
        # in progress (or re-sending this request) is free, and a processed episode is unlocked.
        # Someone who already paid for this episode retries it free: a transcript that succeeded
        # but whose AI stage failed was charged twice for one episode (2026-10-30).
        user_id = current_user_id()
        title = str(episode_row["title"] or f"单集 #{episode_id}")
        charged = 0
        if self.credits is not None:
            joining = self.asr_run_store.get_by_confirmation(
                confirmation_id
            ) or self.asr_run_store.get_active_episode_run(episode_id)
            if joining is None and not self.credits.paid_processing(user_id, episode_id):
                charged = self.credits.charge_processing(
                    user_id,
                    episode_id=episode_id,
                    title=title,
                    duration_seconds=episode_row["duration_seconds"],
                    confirmation_id=confirmation_id,
                )

        try:
            result = self.asr_service.start(
                episode_id,
                profile_id=asr_profile_id,
                confirmation_id=confirmation_id,
                confirm_asr=confirm_asr,
                mode=mode,
                post_processor=post_processor,
            )
        except Exception:
            self._refund(user_id, episode_id, confirmation_id, charged, title)
            raise
        if result.get("deduplicated") or result.get("active_reused"):
            # Another request started this episode between the check and the start.
            self._refund(user_id, episode_id, confirmation_id, charged, title)

        self.asr_run_store.record_user_episode_request(
            run_id=str(result["id"]),
            episode_id=episode_id,
            mode=mode,
            include_ai=include_ai,
        )
        return result

    def _refund(
        self, user_id: int, episode_id: int, confirmation_id: str, amount: int, title: str
    ) -> None:
        if self.credits is not None and amount > 0:
            self.credits.refund_processing(
                user_id,
                episode_id=episode_id,
                confirmation_id=confirmation_id,
                amount=amount,
                title=f"单集处理未开始: {title}",
            )

    def start_ai(self, episode_id: int, *, provider_id: int) -> dict[str, Any]:
        """Retry cleanup and knowledge without re-running the authorized ASR."""

        if not self.database.episode_rows([episode_id]):
            raise EpisodeProcessingNotFound("Episode not found")
        if not self.has_source_transcript(episode_id):
            raise EpisodeAIProcessingConflict(
                "AI-only processing requires an existing successful corrected transcript"
            )
        if not self.transcript_segments(episode_id):
            raise EpisodeAIProcessingConflict(
                "AI-only processing requires existing transcript segments"
            )

        active_ai_provider = self.active_ai_provider()
        if provider_id != int(active_ai_provider["id"]):
            raise ValueError("AI provider must match the current Developer profile")
        self.validate_ai_provider(provider_id)

        existing = self.active_job(episode_id, "EPISODE_AI_PIPELINE")
        if existing is not None:
            return {
                "job_id": str(existing["id"]),
                "kind": "EPISODE_AI_PIPELINE",
                "status": str(existing["status"]),
                "deduplicated": True,
            }

        def generate_ai_pipeline() -> None:
            self.episode_ai_service.generate(
                episode_id,
                task="cleanup",
                provider_id=provider_id,
            )
            self._generate_gemini_knowledge_with_retry(
                episode_id, provider_id=provider_id, provider=active_ai_provider
            )

        job_id = self.launch_job(
            kind="EPISODE_AI_PIPELINE",
            command=None,
            episode_id=episode_id,
            after_success=generate_ai_pipeline,
        )
        with self.database.connect() as connection:
            launched = connection.execute(
                "SELECT status FROM processing_jobs WHERE id=?", (job_id,)
            ).fetchone()
        status = str(launched["status"]) if launched is not None else "PENDING"
        return {
            "job_id": job_id,
            "kind": "EPISODE_AI_PIPELINE",
            "status": status,
            "deduplicated": False,
        }

    def _generate_gemini_knowledge_with_retry(
        self, episode_id: int, *, provider_id: int, provider: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Retry only the failed knowledge stage; published data stays transactional."""

        attempts = 1 + _knowledge_retry_count(provider)
        last_error: Exception | None = None
        for attempt in range(attempts):
            try:
                return self.episode_ai_service.generate(
                    episode_id,
                    task="knowledge",
                    provider_id=provider_id,
                )
            except Exception as error:  # noqa: BLE001 - classify before bounded retry
                last_error = error
                if attempt + 1 >= attempts or not _is_retryable_knowledge_error(error):
                    raise
        assert last_error is not None
        raise last_error
