from __future__ import annotations

from typing import Any

import httpx
import pytest

from podcast_news_lab.discovery.apple_directory import (
    APPLE_LOOKUP_URL,
    AppleDirectoryClient,
    AppleDirectoryError,
)


@pytest.fixture(autouse=True)
def isolated_directory_cache(monkeypatch):
    from podcast_news_lab.discovery import apple_directory
    from podcast_news_lab.discovery.apple_directory_cache import AppleDirectoryCache

    monkeypatch.setattr(apple_directory, "_responses", AppleDirectoryCache())


class FakeResponse:
    def __init__(self, payload: dict[str, Any]) -> None:
        self.payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self.payload


def episode(track_id: int, *, title: str = "节目") -> dict[str, object]:
    return {
        "wrapperType": "podcastEpisode",
        "kind": "podcast-episode",
        "collectionId": 123,
        "trackId": track_id,
        "collectionName": "半拿铁 | 商业沉浮录",
        "trackName": title,
        "releaseDate": "2026-08-21T12:00:00Z",
        "trackTimeMillis": 120000,
        "description": "<p>真实目录说明</p>",
        "episodeUrl": f"https://example.com/{track_id}.mp3",
        "trackViewUrl": f"https://podcasts.apple.com/cn/podcast/id123?i={track_id}",
    }


def test_content_search_expands_matching_podcast_and_deduplicates(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, dict[str, object]]] = []

    def get(url: str, **kwargs: Any) -> FakeResponse:
        params = kwargs["params"]
        calls.append((url, params))
        if url == APPLE_LOOKUP_URL:
            return FakeResponse({"results": [episode(1), episode(2)]})
        if params["entity"] == "podcast":
            return FakeResponse(
                {
                    "results": [
                        {
                            "collectionId": 123,
                            "collectionName": "半拿铁 | 商业沉浮录",
                            "artistName": "刘飞与潇磊",
                            "feedUrl": "https://example.com/feed.xml",
                            "collectionViewUrl": "https://podcasts.apple.com/cn/podcast/id123",
                        }
                    ]
                }
            )
        return FakeResponse({"results": [episode(2), episode(3, title="直接命中")]})

    monkeypatch.setattr(httpx, "get", get)

    bundle = AppleDirectoryClient().search_content(
        query="半拿铁",
        country="cn",
        podcast_limit=30,
        episode_limit=100,
    )

    assert [item.track_id for item in bundle.episodes] == ["2", "3", "1"]
    assert bundle.episodes[0].feed_url == "https://example.com/feed.xml"
    assert bundle.episodes[0].description == "真实目录说明"
    assert bundle.episodes[0].duration_seconds == 120
    assert bundle.errors == ()
    assert [params["entity"] for _, params in calls] == [
        "podcast",
        "podcastEpisode",
        "podcastEpisode",
    ]


def test_content_search_keeps_direct_results_when_lookup_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def get(url: str, **kwargs: Any) -> FakeResponse:
        params = kwargs["params"]
        if url == APPLE_LOOKUP_URL:
            raise httpx.ConnectError("lookup offline")
        if params["entity"] == "podcast":
            return FakeResponse({"results": [{"collectionId": 123, "collectionName": "半拿铁"}]})
        return FakeResponse({"results": [episode(3)]})

    monkeypatch.setattr(httpx, "get", get)

    bundle = AppleDirectoryClient().search_content(
        query="半拿铁",
        country="cn",
        podcast_limit=30,
        episode_limit=100,
    )

    assert [item.track_id for item in bundle.episodes] == ["3"]
    assert bundle.errors and bundle.errors[0].startswith("episode lookup 123:")


def test_content_search_raises_when_all_directory_requests_fail(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail(*args: Any, **kwargs: Any) -> FakeResponse:
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(httpx, "get", fail)

    with pytest.raises(AppleDirectoryError, match="podcast search"):
        AppleDirectoryClient().search_content(
            query="半拿铁",
            country="cn",
            podcast_limit=30,
            episode_limit=100,
        )


def test_response_cache_expiry_failure_and_bounded_capacity():
    from podcast_news_lab.discovery.apple_directory_cache import AppleDirectoryCache

    now = [0]
    cache = AppleDirectoryCache(ttl=10, capacity=2, clock=lambda: now[0])
    calls = []

    def fetch():
        calls.append(1)
        return {"results": [len(calls)]}

    assert cache.get("one", fetch) == cache.get("one", fetch)
    assert len(calls) == 1
    now[0] = 11
    assert cache.get("one", fetch)["results"] == [2]
    cache.get("two", fetch)
    cache.get("three", fetch)
    assert len(cache.values) == 2 and "one" not in cache.values
    with pytest.raises(ValueError):
        cache.get("failed", lambda: (_ for _ in ()).throw(ValueError("offline")))
    assert "failed" not in cache.values and "failed" not in cache.pending
    assert cache.get("failed", fetch)


def test_same_directory_request_shares_one_inflight_fetch():
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from podcast_news_lab.discovery.apple_directory_cache import AppleDirectoryCache

    cache = AppleDirectoryCache()
    started, release = Event(), Event()
    calls = []

    def fetch():
        calls.append(1)
        started.set()
        assert release.wait(2)
        return {"results": []}

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(cache.get, "same", fetch)
        assert started.wait(2)
        second = pool.submit(cache.get, "same", fetch)
        release.set()
        assert first.result() == second.result()
    assert len(calls) == 1


def test_lookup_episode_reads_the_podcast_listing_because_track_lookup_is_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, object]] = []

    def get(url: str, **kwargs: Any) -> FakeResponse:
        params = kwargs["params"]
        calls.append(params)
        assert url == APPLE_LOOKUP_URL
        # Apple answers an episode only inside its podcast's lookup listing.
        if params["id"] != "123":
            return FakeResponse({"resultCount": 0, "results": []})
        other = {**episode(9), "collectionId": 456}
        podcast = {"wrapperType": "track", "kind": "podcast", "collectionId": 123}
        return FakeResponse({"results": [podcast, episode(1), episode(2), other]})

    monkeypatch.setattr(httpx, "get", get)
    client = AppleDirectoryClient()

    found = client.lookup_episode(track_id="2", collection_id="123", country="cn")
    assert (found.track_id, found.collection_id) == ("2", "123")
    assert found.enclosure_url == "https://example.com/2.mp3"
    assert calls[0] == {
        "id": "123",
        "country": "cn",
        "media": "podcast",
        "entity": "podcastEpisode",
        "limit": 200,
    }
    for track_id in ("9", "404"):
        monkeypatch.setattr(
            "podcast_news_lab.discovery.apple_directory.fetch_episode_page",
            lambda **kwargs: {"results": []},
        )
        with pytest.raises(AppleDirectoryError):
            client.lookup_episode(track_id=track_id, collection_id="123", country="cn")


def test_old_episode_missing_from_lookup_uses_exact_public_page_and_cache(monkeypatch):
    calls = []
    monkeypatch.setattr(httpx, "get", lambda *args, **kwargs: FakeResponse({"results": []}))

    def page(**identity):
        calls.append(identity)
        return {"results": [episode(900)]}

    monkeypatch.setattr("podcast_news_lab.discovery.apple_directory.fetch_episode_page", page)
    client = AppleDirectoryClient()
    for _ in range(2):
        result = client.lookup_episode(track_id="900", collection_id="123")
        assert result.track_id == "900" and result.enclosure_url == "https://example.com/900.mp3"
    assert calls == [{"collection_id": "123", "track_id": "900", "country": "cn"}]
