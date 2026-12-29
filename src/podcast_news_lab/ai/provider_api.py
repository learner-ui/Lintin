"""FastAPI boundary for LLM provider profiles and connection checks."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from podcast_news_lab.accounts.api import hosted_admin_dependency, viewer_is_member
from podcast_news_lab.ai.errors import (
    AIProviderConflict,
    AIProviderNotFound,
    AIProviderSecretError,
    AIProviderValidationError,
    AIRunAlreadyRunning,
    AIRunNotFound,
)
from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.run_service import AIRunService
from podcast_news_lab.api.schemas import AIModelListDraft, AIProviderCreate, AISettingsUpdate


def raise_ai_http_error(exc: Exception) -> None:
    if isinstance(exc, (AIProviderNotFound, AIRunNotFound)):
        raise HTTPException(404, str(exc)) from exc
    if isinstance(exc, AIProviderValidationError):
        raise HTTPException(400, str(exc)) from exc
    if isinstance(exc, AIRunAlreadyRunning):
        raise HTTPException(409, str(exc), headers={"Retry-After": "8"}) from exc
    if isinstance(exc, AIProviderConflict):
        raise HTTPException(409, str(exc)) from exc
    if isinstance(exc, AIProviderSecretError):
        raise HTTPException(500, str(exc)) from exc
    raise exc


def _member_view(profile: dict[str, Any]) -> dict[str, Any]:
    """What features need (id, model, enabled, key present), not where the provider lives."""
    return {**profile, "base_url": "", "last_test_message": None}


def create_ai_provider_router(
    providers: AIProviderService,
    runs: AIRunService,
) -> APIRouter:
    router = APIRouter()
    admin_only = [
        Depends(hosted_admin_dependency(detail="模型与语音识别配置只有管理员可以修改。"))
    ]

    @router.get("/api/ai/settings")
    def get_ai_settings(request: Request) -> dict[str, object]:
        settings = providers.settings(cached_presence=True)
        return _member_view(settings) if viewer_is_member(request) else settings

    @router.put("/api/ai/settings", dependencies=admin_only)
    def update_ai_settings(request: AISettingsUpdate) -> dict[str, object]:
        try:
            return providers.update_active(request)
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.get("/api/ai/providers")
    def list_ai_providers(request: Request) -> list[dict[str, object]]:
        profiles = providers.list_profiles(cached_presence=True)
        return [_member_view(item) for item in profiles] if viewer_is_member(request) else profiles

    @router.post("/api/ai/providers", dependencies=admin_only)
    def create_ai_provider(request: AIProviderCreate) -> dict[str, object]:
        try:
            return providers.create(request)
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.put("/api/ai/providers/{provider_id:int}", dependencies=admin_only)
    def update_ai_provider(
        provider_id: int,
        request: AISettingsUpdate,
    ) -> dict[str, object]:
        try:
            return providers.update(provider_id, request)
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.post("/api/ai/providers/{provider_id:int}/activate", dependencies=admin_only)
    def activate_ai_provider(provider_id: int) -> dict[str, object]:
        try:
            return providers.activate(provider_id)
        except Exception as exc:
            raise_ai_http_error(exc)

    @router.post("/api/ai/models", dependencies=admin_only)
    def list_ai_models(provider_id: int | None = None) -> dict[str, object]:
        try:
            return providers.list_models(provider_id)
        except (AIProviderNotFound, AIProviderConflict) as exc:
            raise_ai_http_error(exc)
        except Exception as exc:
            raise HTTPException(502, f"Could not read provider models: {exc}") from exc

    @router.post("/api/ai/models/preview", dependencies=admin_only)
    def preview_ai_models(request: AIModelListDraft) -> dict[str, object]:
        try:
            return providers.preview_models(**request.model_dump())
        except (AIProviderValidationError, AIProviderNotFound) as exc:
            raise_ai_http_error(exc)
        except Exception as exc:
            raise HTTPException(502, "无法拉取模型，请检查地址、密钥或手动填写模型") from exc

    @router.delete("/api/ai/providers/{provider_id:int}", dependencies=admin_only)
    def delete_ai_provider(provider_id: int) -> dict[str, bool]:
        try:
            providers.delete(provider_id)
        except Exception as exc:
            raise_ai_http_error(exc)
        return {"deleted": True}

    @router.post("/api/ai/test", dependencies=admin_only)
    def test_ai_provider(provider_id: int | None = None) -> dict[str, object]:
        resolved_provider_id: int | None = None
        try:
            profile = providers.internal_profile(provider_id)
            resolved_provider_id = int(profile["id"])
            result = runs.run(
                task="connection_test",
                system="请简短回答用户的问题。",
                user="播客是什么？",
                require_enabled=False,
                provider_id=resolved_provider_id,
            )
        except (AIProviderNotFound, AIProviderConflict, AIRunAlreadyRunning) as exc:
            raise_ai_http_error(exc)
        except Exception as exc:
            message = str(exc)[:600]
            if resolved_provider_id is not None:
                providers.record_test(resolved_provider_id, status="FAILED", message=message)
            raise HTTPException(502, f"Provider test failed: {message}") from exc
        assert resolved_provider_id is not None
        message = str(result["output"])[:200]
        providers.record_test(resolved_provider_id, status="SUCCEEDED", message=message)
        return {"status": "SUCCEEDED", "message": message, "run_id": result["run_id"]}

    return router
