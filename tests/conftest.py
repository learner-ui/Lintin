"""Keep synthetic test credentials out of a developer's system Keychain."""

import pytest

from podcast_news_lab.ai_provider import MacKeychainSecretStore


@pytest.fixture(autouse=True)
def isolate_provider_credentials(monkeypatch):
    monkeypatch.delenv("PNLAB_AI_API_KEY", raising=False)
    monkeypatch.setattr(MacKeychainSecretStore, "_has_keychain", property(lambda self: False))
