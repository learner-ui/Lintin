from __future__ import annotations

from pathlib import Path

import httpx
import pytest

from tests.api.support import seeded_client


@pytest.fixture(autouse=True)
def isolated_directory_cache(monkeypatch):
    from podcast_news_lab.discovery import apple_directory
    from podcast_news_lab.discovery.apple_directory_cache import AppleDirectoryCache

    monkeypatch.setattr(apple_directory, "_responses", AppleDirectoryCache())


@pytest.fixture(autouse=True)
def offline_feeds(monkeypatch):
    """Directory-only shows would have their RSS read for a description; stay offline."""
    from podcast_news_lab.library import directory_descriptions

    def offline(url: str, **kwargs: object) -> tuple[bytes, str]:
        raise ValueError("offline")

    monkeypatch.setattr(directory_descriptions, "fetch_preview_bytes", offline)


def test_apple_directory_search_marks_existing_catalog_entries(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class AppleResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {
                "results": [
                    {
                        "collectionId": 123,
                        "collectionName": "测试播客",
                        "artistName": "测试作者",
                        "feedUrl": "https://example.com/feed.xml",
                    },
                    {
                        "collectionId": 456,
                        "collectionName": "目录播客",
                        "feedUrl": "https://example.com/directory.xml",
                    },
                ]
            }

    monkeypatch.setattr(httpx, "get", lambda *args, **kwargs: AppleResponse())
    client = seeded_client(tmp_path)

    response = client.get("/api/apple/search", params={"query": "测试"})

    assert response.status_code == 200
    assert response.json()[0]["podcast_id"] == 1
    assert response.json()[1]["podcast_id"] is None


def test_apple_directory_failure_isolated_as_provider_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fail(*args, **kwargs):  # noqa: ANN002, ANN003, ANN202
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(httpx, "get", fail)
    client = seeded_client(tmp_path)

    response = client.get("/api/apple/search", params={"query": "测试"})

    assert response.status_code == 502
    assert "Apple search failed" in response.json()["detail"]


def test_content_search_accepts_one_character_but_rejects_empty_query(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []

    class EmptyResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"results": []}

    def get(url: str, **kwargs: object) -> EmptyResponse:
        calls.append(url)
        return EmptyResponse()

    monkeypatch.setattr(httpx, "get", get)
    client = seeded_client(tmp_path)
    assert client.get("/api/apple/content-search", params={"query": "a"}).status_code == 200
    assert calls
    calls.clear()
    assert client.get("/api/apple/content-search", params={"query": ""}).status_code == 422
    assert not calls


def test_apple_content_search_maps_existing_identity_without_importing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class AppleResponse:
        def __init__(self, results: list[dict[str, object]]) -> None:
            self.results = results

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"results": self.results}

    podcast_result = {
        "collectionId": 123,
        "collectionName": "测试播客",
        "artistName": "测试作者",
        "feedUrl": "https://example.com/feed.xml",
        "collectionViewUrl": "https://podcasts.apple.com/cn/podcast/id123",
    }
    local_episode_result = {
        "wrapperType": "podcastEpisode",
        "kind": "podcast-episode",
        "collectionId": 123,
        "trackId": 900,
        "collectionName": "测试播客",
        "trackName": "测试节目",
        "episodeUrl": "https://example.com/audio.mp3",
        "trackViewUrl": "https://podcasts.apple.com/cn/podcast/id123?i=900",
    }
    directory_episode_result = {
        **local_episode_result,
        "trackId": 901,
        "trackName": "目录节目",
        "episodeUrl": "https://example.com/directory.mp3",
        "trackViewUrl": "https://podcasts.apple.com/cn/podcast/id123?i=901",
    }

    def get(url: str, **kwargs: object) -> AppleResponse:
        params = kwargs["params"]
        assert isinstance(params, dict)
        if url.endswith("/lookup"):
            return AppleResponse([local_episode_result, directory_episode_result])
        if params["entity"] == "podcast":
            return AppleResponse([podcast_result])
        return AppleResponse([local_episode_result])

    monkeypatch.setattr(httpx, "get", get)
    client = seeded_client(tmp_path)

    response = client.get("/api/apple/content-search", params={"query": "测试播客"})

    assert response.status_code == 200
    payload = response.json()
    assert payload["podcasts"][0]["podcast_id"] == 1
    assert [item["track_id"] for item in payload["episodes"]] == ["900", "901"]
    assert payload["episodes"][0]["episode_id"] == 1
    assert payload["episodes"][0]["podcast_id"] == 1
    assert payload["episodes"][1]["episode_id"] is None
    assert payload["episodes"][1]["podcast_id"] == 1
    assert payload["episodes"][1]["source_provider"] == "apple"
    assert payload["episodes"][1]["catalog_status"] == "directory"
    assert payload["errors"] == []
    assert client.get("/api/stats").json()["episodes"] == 1


def test_apple_content_search_maps_direct_episode_when_podcast_hit_is_not_returned(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class AppleResponse:
        def __init__(self, results: list[dict[str, object]]) -> None:
            self.results = results

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"results": self.results}

    unrelated_podcast = {
        "collectionId": 999,
        "collectionName": "不相关播客",
        "artistName": "目录作者",
        "feedUrl": "https://example.com/unrelated.xml",
    }
    direct_episode = {
        "wrapperType": "podcastEpisode",
        "kind": "podcast-episode",
        "collectionId": 123,
        "trackId": 902,
        "collectionName": "测试播客",
        "trackName": "测试 节目",
        "episodeUrl": "https://example.com/audio.mp3",
        "trackViewUrl": "https://podcasts.apple.com/cn/podcast/id123?i=902",
    }

    def get(url: str, **kwargs: object) -> AppleResponse:
        params = kwargs["params"]
        assert isinstance(params, dict)
        if params.get("entity") == "podcast":
            return AppleResponse([unrelated_podcast])
        return AppleResponse([direct_episode])

    monkeypatch.setattr(httpx, "get", get)
    client = seeded_client(tmp_path)

    response = client.get("/api/apple/content-search", params={"query": "测试节目"})

    assert response.status_code == 200
    episode_result = response.json()["episodes"][0]
    assert episode_result["episode_id"] == 1
    assert episode_result["podcast_id"] == 1
    assert episode_result["source_provider"] == "apple"


def test_apple_content_search_expand_reports_storefronts_and_keeps_primary_first(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class AppleResponse:
        def __init__(self, results: list[dict[str, object]]) -> None:
            self.results = results

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"results": self.results}

    calls: list[tuple[str, str]] = []

    def get(url: str, **kwargs: object) -> AppleResponse:
        params = kwargs["params"]
        assert isinstance(params, dict)
        country = str(params["country"])
        entity = str(params["entity"])
        calls.append((country, entity))
        collection_id = {"cn": 100, "hk": 101, "tw": 102, "us": 103}[country]
        track_id = {"cn": 200, "hk": 201, "tw": 202, "us": 203}[country]
        if entity == "podcast":
            return AppleResponse([
                {
                    "collectionId": collection_id,
                    "collectionName": f"商业 {country}",
                    "feedUrl": f"https://example.com/{country}.xml",
                }
            ])
        return AppleResponse([
            {
                "wrapperType": "podcastEpisode",
                "kind": "podcast-episode",
                "collectionId": collection_id,
                "trackId": track_id,
                "collectionName": f"商业 {country}",
                "trackName": f"节目 {country}",
                "episodeUrl": f"https://example.com/{country}.mp3",
            }
        ])

    monkeypatch.setattr(httpx, "get", get)
    client = seeded_client(tmp_path)

    response = client.get(
        "/api/apple/content-search",
        params={"query": "商业", "expand": "true", "podcast_limit": 10, "episode_limit": 10},
    )

    assert response.status_code == 200
    payload = response.json()
    assert [item["country"] for item in payload["podcasts"]] == ["cn", "hk", "tw", "us"]
    assert [item["country"] for item in payload["episodes"]] == ["cn", "hk", "tw", "us"]
    assert [source["storefront"] for source in payload["sources"]] == ["cn", "hk", "tw", "us"]
    assert calls.count(("cn", "podcast")) == 1


def test_podcast_results_carry_a_description_although_apple_sends_none(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from podcast_news_lab.library import directory_descriptions

    class AppleResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            # Apple's podcast entity has no description field at all.
            return {
                "results": [
                    {"collectionId": 123, "collectionName": "测试播客",
                     "feedUrl": "https://example.com/feed.xml"},
                    {"collectionId": 456, "collectionName": "Chris的加密早咖啡",
                     "feedUrl": "https://example.com/chris.xml"},
                    {"collectionId": 789, "collectionName": "没有RSS的早咖啡"},
                ]
            }  # fmt: skip

    fetched: list[str] = []

    def feed(url: str, **kwargs: object) -> tuple[bytes, str]:
        fetched.append(url)
        return (
            "<?xml version='1.0'?><rss version='2.0'><channel><title>Chris的加密早咖啡</title>"
            "<description><![CDATA[<p>每天十分钟，<b>加密行业</b>新闻。</p>]]></description>"
            "<item><title>第一期</title><guid>1</guid>"
            "<enclosure url='https://example.com/1.mp3' type='audio/mpeg'/></item>"
            "</channel></rss>"
        ).encode(), url

    monkeypatch.setattr(httpx, "get", lambda *args, **kwargs: AppleResponse())
    monkeypatch.setattr(directory_descriptions, "fetch_preview_bytes", feed)
    client = seeded_client(tmp_path)

    payload = client.get("/api/apple/content-search", params={"query": "早咖啡"}).json()
    by_id = {item["collection_id"]: item for item in payload["podcasts"]}
    assert by_id["123"]["podcast_id"] == 1 and by_id["123"]["description"] == "说明"
    assert by_id["456"]["description"] == "每天十分钟， 加密行业 新闻。"
    assert by_id["789"]["description"] is None
    # Only the show missing from the catalog is read, and only once across searches.
    client.get("/api/apple/content-search", params={"query": "早咖啡"})
    assert fetched == ["https://example.com/chris.xml"]


def test_local_and_directory_podcasts_carry_their_public_popularity(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from podcast_news_lab.db import Database
    from podcast_news_lab.discovery.popularity_store import PodcastPopularityStore

    class AppleResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {
                "results": [
                    {"collectionId": 123, "collectionName": "测试播客", "artistName": "测试作者"},
                    {"collectionId": 456, "collectionName": "测试榜单播客"},
                    {"collectionId": 789, "collectionName": "测试冷门播客"},
                ]
            }  # fmt: skip

    monkeypatch.setattr(httpx, "get", lambda *args, **kwargs: AppleResponse())
    client = seeded_client(tmp_path)
    PodcastPopularityStore(Database(tmp_path / "library.sqlite3")).replace(
        "xyzrank-xiaoyuzhou",
        [
            ("a", "测试播客", "测试播客", "测试作者", 9, 1200.0),
            ("b", "测试榜单播客", "测试榜单播客", None, 3, 56000.0),
        ],
        fetched_at="2026-10-28T00:00:00+00:00",
    )

    local = client.get("/api/search", params={"query": "测试"}).json()
    assert local["podcasts"][0]["popularity"] == 1200.0
    directory = client.get("/api/apple/content-search", params={"query": "测试"}).json()
    assert {item["collection_id"]: item["popularity"] for item in directory["podcasts"]} == {
        "123": 1200.0,
        "456": 56000.0,
        "789": None,
    }
