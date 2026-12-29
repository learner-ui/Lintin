from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field, SecretStr

from podcast_news_lab.accounts.api import hosted_admin_dependency, viewer_is_member
from podcast_news_lab.asr.contracts import ASRProviderKind
from podcast_news_lab.asr.provider_store import (
    ASRCredentialNotFound,
    ASRProfileNotFound,
    ASRProviderStore,
    ASRProviderStoreError,
)
from podcast_news_lab.asr.run_store import ASRRunNotFound, ASRRunStore
from podcast_news_lab.asr.verification import (
    ASRPaymentConfirmationRequired,
    ASRVerificationError,
    ASRVerificationService,
)


class ASRProfileCreate(BaseModel):
    provider_type: ASRProviderKind
    display_name: str = Field(min_length=1, max_length=80)
    base_url: str | None = Field(default=None, max_length=500)
    selected_model: str | None = Field(default=None, max_length=200)


class ASRProfileUpdate(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    base_url: str = Field(max_length=500)
    selected_model: str = Field(max_length=200)
    enabled: bool = False
    active_for_tasks: list[Literal["episode_processing"]] | None = Field(
        default=None,
        max_length=8,
    )


class ASRCredentialCreate(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    api_key: SecretStr | None = None
    access_key_id: SecretStr | None = None
    access_key_secret: SecretStr | None = None
    app_key: SecretStr | None = None
    oss_bucket: str | None = Field(default=None, max_length=255)
    enabled: bool = True


class ASRCredentialUpdate(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    enabled: bool
    api_key: SecretStr | None = None
    access_key_id: SecretStr | None = None
    access_key_secret: SecretStr | None = None
    app_key: SecretStr | None = None
    oss_bucket: str | None = Field(default=None, max_length=255)


class ASRPaidVerificationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm_paid: bool
    confirmation_id: str = Field(min_length=8, max_length=128)


def _raise_store_error(exc: ValueError) -> None:
    if isinstance(exc, (ASRProfileNotFound, ASRCredentialNotFound)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc


def _member_view(profile: dict[str, Any]) -> dict[str, Any]:
    """Readiness for features (type, model, ready credentials), not addresses or credentials."""
    return {**profile, "base_url": "", "last_probe_message": None, "credentials": []}


def create_asr_provider_router(
    store: ASRProviderStore,
    run_store: ASRRunStore,
    verification: ASRVerificationService,
) -> APIRouter:
    router = APIRouter(prefix="/api/asr/providers", tags=["asr-providers"])
    admin_only = [
        Depends(hosted_admin_dependency(detail="模型与语音识别配置只有管理员可以修改。"))
    ]

    @router.get("")
    def list_profiles(request: Request) -> list[dict[str, Any]]:
        profiles = store.list_profiles()
        return [_member_view(item) for item in profiles] if viewer_is_member(request) else profiles

    @router.get("/{profile_id:int}")
    def get_profile(profile_id: int, request: Request) -> dict[str, Any]:
        try:
            profile = store.get_profile(profile_id)
        except ASRProfileNotFound as exc:
            _raise_store_error(exc)
        return _member_view(profile) if viewer_is_member(request) else profile

    @router.post("", status_code=status.HTTP_201_CREATED, dependencies=admin_only)
    def create_profile(request: ASRProfileCreate) -> dict[str, Any]:
        try:
            return store.create_profile(
                provider_type=request.provider_type,
                display_name=request.display_name,
                base_url=request.base_url,
                selected_model=request.selected_model,
            )
        except (ASRProviderStoreError, ValueError) as exc:
            _raise_store_error(exc)

    @router.put("/{profile_id:int}", dependencies=admin_only)
    def update_profile(profile_id: int, request: ASRProfileUpdate) -> dict[str, Any]:
        try:
            return store.update_profile(
                profile_id,
                display_name=request.display_name,
                base_url=request.base_url,
                selected_model=request.selected_model,
                enabled=request.enabled,
                active_for_tasks=request.active_for_tasks,
            )
        except (ASRProviderStoreError, ValueError) as exc:
            _raise_store_error(exc)

    @router.delete(
        "/{profile_id:int}",
        status_code=status.HTTP_204_NO_CONTENT,
        dependencies=admin_only,
    )
    def delete_profile(profile_id: int) -> Response:
        try:
            store.delete_profile(profile_id)
        except ASRProviderStoreError as exc:
            _raise_store_error(exc)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @router.post(
        "/{profile_id:int}/credentials",
        status_code=status.HTTP_201_CREATED,
        dependencies=admin_only,
    )
    def create_credential(profile_id: int, request: ASRCredentialCreate) -> dict[str, Any]:
        try:
            return store.create_credential(
                profile_id,
                label=request.label,
                api_key=(
                    request.api_key.get_secret_value() if request.api_key is not None else None
                ),
                access_key_id=(
                    request.access_key_id.get_secret_value()
                    if request.access_key_id is not None
                    else None
                ),
                access_key_secret=(
                    request.access_key_secret.get_secret_value()
                    if request.access_key_secret is not None
                    else None
                ),
                app_key=(
                    request.app_key.get_secret_value() if request.app_key is not None else None
                ),
                oss_bucket=request.oss_bucket,
                enabled=request.enabled,
            )
        except (ASRProviderStoreError, ValueError) as exc:
            _raise_store_error(exc)

    @router.put("/{profile_id:int}/credentials/{credential_id:int}", dependencies=admin_only)
    def update_credential(
        profile_id: int,
        credential_id: int,
        request: ASRCredentialUpdate,
    ) -> dict[str, Any]:
        api_key = request.api_key.get_secret_value() if request.api_key is not None else None
        try:
            return store.update_credential(
                profile_id,
                credential_id,
                label=request.label,
                enabled=request.enabled,
                api_key=api_key,
                access_key_id=(
                    request.access_key_id.get_secret_value()
                    if request.access_key_id is not None
                    else None
                ),
                access_key_secret=(
                    request.access_key_secret.get_secret_value()
                    if request.access_key_secret is not None
                    else None
                ),
                app_key=(
                    request.app_key.get_secret_value() if request.app_key is not None else None
                ),
                oss_bucket=request.oss_bucket,
            )
        except (ASRProviderStoreError, ValueError) as exc:
            _raise_store_error(exc)

    @router.delete(
        "/{profile_id:int}/credentials/{credential_id:int}",
        status_code=status.HTTP_204_NO_CONTENT,
        dependencies=admin_only,
    )
    def delete_credential(profile_id: int, credential_id: int) -> Response:
        try:
            store.delete_credential(profile_id, credential_id)
        except ASRProviderStoreError as exc:
            _raise_store_error(exc)
        return Response(status_code=status.HTTP_204_NO_CONTENT)

    @router.post("/{profile_id:int}/probe", dependencies=admin_only)
    def probe_profile(profile_id: int) -> dict[str, Any]:
        try:
            return store.probe_profile(profile_id)
        except ASRProviderStoreError as exc:
            _raise_store_error(exc)

    @router.post("/{profile_id:int}/paid-verification", dependencies=admin_only)
    def paid_verification(profile_id: int, request: ASRPaidVerificationRequest) -> dict[str, Any]:
        try:
            return verification.verify(
                profile_id,
                confirm_paid=request.confirm_paid,
                confirmation_id=request.confirmation_id,
            )
        except ASRPaymentConfirmationRequired as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        except (ASRProviderStoreError, ASRVerificationError, ValueError) as exc:
            _raise_store_error(exc)

    @router.get("/{profile_id:int}/verification-runs", dependencies=admin_only)
    def list_verification_runs(profile_id: int, limit: int = 20) -> list[dict[str, Any]]:
        try:
            store.get_profile(profile_id)
            return run_store.list_runs(profile_id, limit=limit)
        except ASRProviderStoreError as exc:
            _raise_store_error(exc)

    @router.get("/verification-runs/{run_id}", dependencies=admin_only)
    def get_verification_run(run_id: str) -> dict[str, Any]:
        try:
            return run_store.get_run(run_id)
        except ASRRunNotFound as exc:
            raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc

    return router
