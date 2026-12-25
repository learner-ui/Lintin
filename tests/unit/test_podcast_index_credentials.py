from __future__ import annotations

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.discovery.podcast_index_credentials import (
    PODCAST_INDEX_API_KEY_ENV,
    PODCAST_INDEX_API_SECRET_ENV,
    PODCAST_INDEX_KEY_ACCOUNT,
    PODCAST_INDEX_SECRET_ACCOUNT,
    delete_podcast_index_credentials,
    load_podcast_index_credentials,
    save_podcast_index_credentials,
)


def test_credentials_round_trip_without_exposing_values(tmp_path) -> None:
    store = MemorySecretStore()

    save_podcast_index_credentials(
        data_root=tmp_path,
        api_key=" public-key ",
        api_secret=" private-secret ",
        secret_store=store,
    )

    credentials = load_podcast_index_credentials(data_root=tmp_path, secret_store=store)
    assert credentials is not None
    assert credentials.api_key == "public-key"
    assert credentials.api_secret == "private-secret"
    assert store.get(PODCAST_INDEX_KEY_ACCOUNT) == "public-key"
    assert store.get(PODCAST_INDEX_SECRET_ACCOUNT) == "private-secret"

    delete_podcast_index_credentials(data_root=tmp_path, secret_store=store)
    assert load_podcast_index_credentials(data_root=tmp_path, secret_store=store) is None


def test_environment_credentials_take_precedence(monkeypatch, tmp_path) -> None:
    store = MemorySecretStore()
    store.set("saved-key", PODCAST_INDEX_KEY_ACCOUNT)
    store.set("saved-secret", PODCAST_INDEX_SECRET_ACCOUNT)
    monkeypatch.setenv(PODCAST_INDEX_API_KEY_ENV, "environment-key")
    monkeypatch.setenv(PODCAST_INDEX_API_SECRET_ENV, "environment-secret")

    credentials = load_podcast_index_credentials(data_root=tmp_path, secret_store=store)

    assert credentials is not None
    assert credentials.api_key == "environment-key"
    assert credentials.api_secret == "environment-secret"


def test_partial_credentials_are_not_treated_as_configured(tmp_path) -> None:
    store = MemorySecretStore()
    store.set("key-only", PODCAST_INDEX_KEY_ACCOUNT)

    assert load_podcast_index_credentials(data_root=tmp_path, secret_store=store) is None
