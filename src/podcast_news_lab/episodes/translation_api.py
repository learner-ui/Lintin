"""FastAPI boundary for episode translation actions."""

from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException

from podcast_news_lab.accounts.credits_store import InsufficientCreditsError
from podcast_news_lab.api.schemas import EpisodeTranslationRequest
from podcast_news_lab.episodes.translation_service import (
    EpisodeTranslationConflict,
    EpisodeTranslationService,
)


def create_episode_translation_router(
    translations: EpisodeTranslationService,
    *,
    provider_error_detail,
) -> APIRouter:
    router = APIRouter()

    @router.get("/api/episodes/{episode_id:int}/translations")
    def list_episode_translations(episode_id: int) -> list[dict[str, object]]:
        return translations.list_runs(episode_id)

    @router.post("/api/episodes/{episode_id:int}/translations")
    def translate_episode(
        episode_id: int,
        request: EpisodeTranslationRequest,
    ) -> dict[str, object]:
        try:
            return translations.translate(
                episode_id,
                language_code=request.language_code,
                provider_id=request.provider_id,
            )
        except HTTPException:
            raise
        except InsufficientCreditsError as exc:
            raise HTTPException(402, str(exc)) from exc
        except EpisodeTranslationConflict as exc:
            raise HTTPException(exc.status_code, str(exc)) from exc
        except (httpx.HTTPStatusError, httpx.TimeoutException) as exc:
            raise HTTPException(503, provider_error_detail(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, f"Episode translation failed: {exc}") from exc

    return router
