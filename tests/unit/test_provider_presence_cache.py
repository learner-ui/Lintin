from concurrent.futures import ThreadPoolExecutor
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from podcast_news_lab.ai.errors import AIProviderConflict
from podcast_news_lab.ai.provider_service import AIProviderService


def test_presence_is_bounded_fresh_by_default_and_expires(monkeypatch):
    clock = [10.0]
    monkeypatch.setattr("podcast_news_lab.ai.provider_service.time.monotonic", lambda: clock[0])
    secrets = Mock()
    secrets.get.return_value = "test-secret"
    service = AIProviderService(Mock(), secrets)
    assert service._key_present("a", cached=True)
    secrets.get.return_value = None
    assert service._key_present("a", cached=True)
    assert secrets.get.call_count == 1
    clock[0] = 40.0
    assert not service._key_present("a", cached=True)
    secrets.get.return_value = "new-test-secret"
    assert service._key_present("a", cached=False)
    assert service._presence["a"][1] is True
    for index in range(130):
        service._key_present(str(index), cached=True)
    assert len(service._presence) == 128
    assert "a" not in service._presence


def test_presence_concurrent_reads_and_failed_lookup():
    secrets = Mock()
    secrets.get.return_value = "test-secret"
    service = AIProviderService(Mock(), secrets)
    with ThreadPoolExecutor(max_workers=8) as pool:
        assert all(pool.map(lambda _: service._key_present("a", cached=True), range(16)))
    assert secrets.get.call_count == 1
    service._invalidate_presence("a")
    secrets.get.side_effect = RuntimeError("lookup failed")
    with pytest.raises(RuntimeError, match="lookup failed"):
        service._key_present("a", cached=True)
    assert "a" not in service._presence
    secrets.get.side_effect = None
    assert service._key_present("a", cached=True)
    assert secrets.get.call_count == 3


def test_configured_does_not_trust_display_cache():
    secrets = Mock()
    secrets.get.return_value = "test-secret"
    store = Mock()
    store.get.return_value = {"enabled": True, "secret_account": "a"}
    service = AIProviderService(store, secrets)
    assert service._key_present("a", cached=True)
    secrets.get.return_value = None
    with pytest.raises(AIProviderConflict, match="API key is not configured"):
        service.configured()


def test_secret_update_invalidates_an_inflight_old_lookup():
    entered, deleted = Event(), Event()
    value = ["test-secret"]
    first = [True]

    def get(_account):
        snapshot = value[0]
        if first[0]:
            first[0] = False
            entered.set()
            assert deleted.wait(5)
        return snapshot

    def delete(_account):
        value[0] = None
        deleted.set()

    secrets = Mock(get=get, delete=delete)
    store = Mock()
    store.get.return_value = dict(secret_account="a", enabled=False, is_active=True)
    service = AIProviderService(store, secrets)
    request = SimpleNamespace(
        base_url="http://127.0.0.1:9999/v1",
        model="test",
        api_key=None,
        clear_api_key=True,
        enabled=False,
        provider_name="test",
        api_mode="auto",
        reasoning_effort="default",
    )
    with ThreadPoolExecutor(max_workers=2) as pool:
        read = pool.submit(service._key_present, "a", cached=True)
        assert entered.wait(5)
        update = pool.submit(service.update, 1, request)
        assert read.result(timeout=5) is True
        assert update.result(timeout=5)["has_api_key"] is False
    assert service._key_present("a", cached=True) is False
