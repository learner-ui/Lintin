"""FastAPI boundary for explicitly confirmed episode ASR processing."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from podcast_news_lab.accounts.credits_store import InsufficientCreditsError
from podcast_news_lab.ai.errors import AIServiceError
from podcast_news_lab.ai.provider_api import raise_ai_http_error
from podcast_news_lab.api.schemas import ProcessRequest
from podcast_news_lab.asr.episode_processing import (
    ASREpisodeConfirmationRequired,
    ASREpisodeProcessingError,
)
from podcast_news_lab.asr.provider_store import ASRProviderStoreError
from podcast_news_lab.download.manager import InsufficientDiskSpaceError
from podcast_news_lab.episodes.processing_service import (
    EpisodeProcessingNotFound,
    EpisodeProcessingService,
)


def create_episode_processing_router(service: EpisodeProcessingService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/episodes/{episode_id:int}/process")
    def process_episode(episode_id: int, request: ProcessRequest) -> dict[str, object]:
        try:
            return service.start(
                episode_id,
                mode=request.mode,
                include_ai=request.include_ai,
                provider_id=request.provider_id,
                asr_profile_id=request.asr_profile_id,
                confirm_asr=request.confirm_asr,
                confirmation_id=request.confirmation_id,
            )
        except HTTPException:
            raise
        except EpisodeProcessingNotFound as exc:
            raise HTTPException(404, str(exc)) from exc
        except AIServiceError as exc:
            raise_ai_http_error(exc)
            raise AssertionError("AI error mapping must raise") from exc
        except InsufficientCreditsError as exc:
            raise HTTPException(402, str(exc)) from exc
        except InsufficientDiskSpaceError as exc:
            raise HTTPException(
                507,
                "服务器处理空间暂时不足，请稍后重试。本次未启动处理，不会扣除积分。",
            ) from exc
        except ASREpisodeConfirmationRequired as exc:
            raise HTTPException(400, str(exc)) from exc
        except (ASREpisodeProcessingError, ASRProviderStoreError, ValueError) as exc:
            raise HTTPException(409, str(exc)) from exc

    return router
