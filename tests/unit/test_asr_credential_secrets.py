from __future__ import annotations

import json

import pytest

from podcast_news_lab.asr.contracts import ASRProviderKind
from podcast_news_lab.asr.credential_secrets import (
    ASRCredentialSecretError,
    decode_provider_secret,
    encode_provider_secret,
)


def test_single_key_provider_round_trips_only_api_key() -> None:
    encoded = encode_provider_secret(
        ASRProviderKind.ELEVENLABS,
        api_key="  secret-key  ",
        access_key_id=None,
        access_key_secret=None,
        app_key=None,
        oss_bucket=None,
    )

    assert encoded == "secret-key"
    assert decode_provider_secret(ASRProviderKind.ELEVENLABS, encoded) == {"api_key": "secret-key"}


def test_tingwu_bundle_is_sorted_json_and_decodes_to_named_fields() -> None:
    encoded = encode_provider_secret(
        ASRProviderKind.TINGWU,
        api_key=None,
        access_key_id=" access-id ",
        access_key_secret="secret",
        app_key="app",
        oss_bucket="bucket",
    )

    assert json.loads(encoded) == {
        "access_key_id": "access-id",
        "access_key_secret": "secret",
        "app_key": "app",
        "oss_bucket": "bucket",
    }
    assert decode_provider_secret(ASRProviderKind.TINGWU, encoded)["oss_bucket"] == "bucket"


@pytest.mark.parametrize(
    "provider_type, kwargs, message",
    [
        (
            ASRProviderKind.TINGWU,
            {
                "api_key": "wrong",
                "access_key_id": "id",
                "access_key_secret": "secret",
                "app_key": "app",
                "oss_bucket": "bucket",
            },
            "bundle fields",
        ),
        (
            ASRProviderKind.ELEVENLABS,
            {
                "api_key": "key",
                "access_key_id": "id",
                "access_key_secret": None,
                "app_key": None,
                "oss_bucket": None,
            },
            "single API key",
        ),
        (
            ASRProviderKind.ELEVENLABS,
            {
                "api_key": "",
                "access_key_id": None,
                "access_key_secret": None,
                "app_key": None,
                "oss_bucket": None,
            },
            "valid API key",
        ),
    ],
)
def test_invalid_provider_secret_input_is_rejected(provider_type, kwargs, message) -> None:
    with pytest.raises(ASRCredentialSecretError, match=message):
        encode_provider_secret(provider_type, **kwargs)


def test_malformed_tingwu_secret_is_treated_as_unavailable() -> None:
    assert decode_provider_secret(ASRProviderKind.TINGWU, "not-json") == {}
    assert decode_provider_secret(ASRProviderKind.TINGWU, '{"app_key":"only"}') == {}
