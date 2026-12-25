"""FastAPI boundary for extra provider keys used in rotation (admin-only in hosted mode)."""

from __future__ import annotations

from fastapi import APIRouter

from podcast_news_lab.ai.provider_api import raise_ai_http_error
from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.api.schemas import AIProviderKeyCreate, AIProviderKeyUpdate


def create_ai_provider_key_router(providers: AIProviderService) -> APIRouter:
    """Keys are written and listed by label only; their values are never returned."""
    router = APIRouter()

    @router.get("/api/ai/providers/{provider_id}/keys")
    def list_provider_keys(provider_id: int) -> list[dict[str, object]]:
        try:
            return providers.list_keys(provider_id)
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.post("/api/ai/providers/{provider_id}/keys")
    def add_provider_key(provider_id: int, request: AIProviderKeyCreate) -> list[dict[str, object]]:
        try:
            return providers.add_key(
                provider_id, label=request.label, api_key=request.api_key.get_secret_value()
            )
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.put("/api/ai/providers/{provider_id}/keys/{key_id}")
    def update_provider_key(
        provider_id: int, key_id: int, request: AIProviderKeyUpdate
    ) -> list[dict[str, object]]:
        try:
            return providers.set_key_enabled(provider_id, key_id, request.enabled)
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.delete("/api/ai/providers/{provider_id}/keys/{key_id}")
    def delete_provider_key(provider_id: int, key_id: int) -> list[dict[str, object]]:
        try:
            return providers.delete_key(provider_id, key_id)
        except Exception as exc:
            raise_ai_http_error(exc)

    return router
