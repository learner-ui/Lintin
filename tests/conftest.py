"""Keep synthetic test credentials out of a developer's system Keychain."""

import socket

import pytest

from podcast_news_lab.ai_provider import MacKeychainSecretStore


@pytest.fixture(autouse=True)
def isolate_provider_credentials(monkeypatch):
    monkeypatch.delenv("PNLAB_AI_API_KEY", raising=False)
    monkeypatch.setattr(MacKeychainSecretStore, "_has_keychain", property(lambda self: False))


@pytest.fixture
def public_feed_dns(monkeypatch):
    """Keep HTTP mocks and metadata job tests independent of the machine's DNS."""
    def lookup(host, port, *args, **kwargs):
        assert host in {"example.com", "blocked.example.com", "cdn.example.com"}
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", lookup)
