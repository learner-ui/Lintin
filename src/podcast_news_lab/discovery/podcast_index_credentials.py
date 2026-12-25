from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from podcast_news_lab.ai_provider import MacKeychainSecretStore, SecretStore

PODCAST_INDEX_API_KEY_ENV = "PNLAB_PODCAST_INDEX_API_KEY"
PODCAST_INDEX_API_SECRET_ENV = "PNLAB_PODCAST_INDEX_API_SECRET"
PODCAST_INDEX_KEY_ACCOUNT = "api-key"
PODCAST_INDEX_SECRET_ACCOUNT = "api-secret"


@dataclass(frozen=True)
class PodcastIndexCredentials:
    api_key: str
    api_secret: str


def create_podcast_index_secret_store(data_root: Path) -> MacKeychainSecretStore:
    return MacKeychainSecretStore(
        data_root / "secrets" / "podcast-index.key",
        service="podcast-news-lab.podcast-index",
    )


def load_podcast_index_credentials(
    *,
    data_root: Path,
    secret_store: SecretStore | None = None,
) -> PodcastIndexCredentials | None:
    api_key = os.getenv(PODCAST_INDEX_API_KEY_ENV, "").strip()
    api_secret = os.getenv(PODCAST_INDEX_API_SECRET_ENV, "").strip()
    store = secret_store or create_podcast_index_secret_store(data_root)
    api_key = api_key or (store.get(PODCAST_INDEX_KEY_ACCOUNT) or "").strip()
    api_secret = api_secret or (store.get(PODCAST_INDEX_SECRET_ACCOUNT) or "").strip()
    if not api_key or not api_secret:
        return None
    return PodcastIndexCredentials(api_key=api_key, api_secret=api_secret)


def save_podcast_index_credentials(
    *,
    data_root: Path,
    api_key: str,
    api_secret: str,
    secret_store: SecretStore | None = None,
) -> None:
    key = api_key.strip()
    secret = api_secret.strip()
    if not key or not secret:
        raise ValueError("Podcast Index API key and secret are required")
    store = secret_store or create_podcast_index_secret_store(data_root)
    store.set(key, PODCAST_INDEX_KEY_ACCOUNT)
    try:
        store.set(secret, PODCAST_INDEX_SECRET_ACCOUNT)
    except Exception:
        store.delete(PODCAST_INDEX_KEY_ACCOUNT)
        raise


def delete_podcast_index_credentials(
    *,
    data_root: Path,
    secret_store: SecretStore | None = None,
) -> None:
    store = secret_store or create_podcast_index_secret_store(data_root)
    store.delete(PODCAST_INDEX_KEY_ACCOUNT)
    store.delete(PODCAST_INDEX_SECRET_ACCOUNT)
