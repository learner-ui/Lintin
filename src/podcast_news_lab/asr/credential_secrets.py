"""Encode/decode ASR credential payloads before they reach SecretStore."""

from __future__ import annotations

import json
from typing import Any

from podcast_news_lab.asr.contracts import ASRProviderKind


class ASRCredentialSecretError(ValueError):
    """Credential input is invalid for the selected provider kind."""


TINGWU_SECRET_FIELDS = ("access_key_id", "access_key_secret", "app_key", "oss_bucket")


def encode_provider_secret(
    provider_type: ASRProviderKind,
    *,
    api_key: str | None,
    access_key_id: str | None,
    access_key_secret: str | None,
    app_key: str | None,
    oss_bucket: str | None,
) -> str:
    """Return the provider-specific opaque value for secure storage."""

    if provider_type is ASRProviderKind.TINGWU:
        if (api_key or "").strip():
            raise ASRCredentialSecretError(
                "Tingwu uses AccessKey/AppKey bundle fields instead of API key"
            )
        payload = {
            "access_key_id": (access_key_id or "").strip(),
            "access_key_secret": (access_key_secret or "").strip(),
            "app_key": (app_key or "").strip(),
            "oss_bucket": (oss_bucket or "").strip(),
        }
        if not all(payload.values()) or any(len(value) > 10_000 for value in payload.values()):
            raise ASRCredentialSecretError(
                "Tingwu requires AccessKey ID, AccessKey Secret, AppKey, and OSS bucket"
            )
        return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    if any(
        (value or "").strip() for value in (access_key_id, access_key_secret, app_key, oss_bucket)
    ):
        raise ASRCredentialSecretError("This ASR provider uses a single API key")
    secret = (api_key or "").strip()
    if not secret or len(secret) > 10_000:
        raise ASRCredentialSecretError("ASR credential must contain a valid API key")
    return secret


def decode_provider_secret(provider_type: ASRProviderKind, value: str | None) -> dict[str, str]:
    """Decode a stored value without ever returning the opaque account name."""

    if not value:
        return {}
    if provider_type is not ASRProviderKind.TINGWU:
        return {"api_key": value}
    try:
        payload: Any = json.loads(value)
    except json.JSONDecodeError:
        return {}
    if not isinstance(payload, dict):
        return {}
    normalized = {name: str(payload.get(name) or "").strip() for name in TINGWU_SECRET_FIELDS}
    return normalized if all(normalized.values()) else {}
