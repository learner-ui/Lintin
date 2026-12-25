from __future__ import annotations

from hashlib import sha1

import httpx
import pytest
import respx

from podcast_news_lab.discovery.podcast_index import (
    PODCAST_INDEX_BASE_URL,
    PodcastIndexClient,
    PodcastIndexError,
    parse_trending,
)


def test_parse_trending_normalizes_official_feed_fields() -> None:
    chart = parse_trending(
        {
            "status": True,
            "feeds": [
                {
                    "id": 42,
                    "url": "https://example.com/feed.xml",
                    "title": "中文节目",
                    "author": "主播",
                    "image": "https://example.com/image.jpg",
                    "artwork": "https://example.com/artwork.jpg",
                    "language": "ZH-cn",
                    "categories": {"65": "News", "102": "Technology"},
                    "trendScore": 12.5,
                },
                {"id": "bad", "url": "javascript:alert(1)", "title": "ignored"},
            ],
        },
        scope="zh,zh-cn",
        source_url="https://api.podcastindex.org/example",
    )

    assert chart.scope == "zh,zh-cn"
    assert len(chart.podcasts) == 1
    podcast = chart.podcasts[0]
    assert podcast.external_id == "42"
    assert podcast.image_url == "https://example.com/artwork.jpg"
    assert podcast.language == "zh-cn"
    assert podcast.categories == ("News", "Technology")
    assert podcast.trend_score == 12.5


def test_parse_trending_rejects_empty_or_failed_payloads() -> None:
    with pytest.raises(PodcastIndexError, match="no feeds array"):
        parse_trending({}, scope="global", source_url="https://example.com")
    with pytest.raises(PodcastIndexError, match="credentials rejected"):
        parse_trending(
            {"status": False, "description": "credentials rejected", "feeds": []},
            scope="global",
            source_url="https://example.com",
        )


@respx.mock
def test_client_signs_trending_request_and_sends_filters() -> None:
    timestamp = 1_700_000_000
    route = respx.get(f"{PODCAST_INDEX_BASE_URL}/podcasts/trending").mock(
        return_value=httpx.Response(
            200,
            json={
                "status": True,
                "feeds": [
                    {
                        "id": 7,
                        "url": "https://example.com/feed.xml",
                        "title": "Example",
                        "categories": {},
                    }
                ],
            },
        )
    )
    client = PodcastIndexClient(
        api_key="key",
        api_secret="secret",
        clock=lambda: timestamp,
    )

    chart = client.fetch_trending(
        limit=25,
        languages=("zh", "ZH", "zh-cn"),
        category="Technology",
    )

    assert chart.scope == "zh,zh-cn"
    assert route.called
    request = route.calls.last.request
    assert request.url.params["max"] == "25"
    assert request.url.params["lang"] == "zh,zh-cn"
    assert request.url.params["cat"] == "Technology"
    assert request.headers["X-Auth-Key"] == "key"
    assert request.headers["X-Auth-Date"] == str(timestamp)
    assert (
        request.headers["Authorization"]
        == sha1(f"keysecret{timestamp}".encode(), usedforsecurity=False).hexdigest()
    )


def test_client_requires_credentials_and_valid_limit() -> None:
    with pytest.raises(ValueError, match="key and secret"):
        PodcastIndexClient(api_key="", api_secret="secret")
    client = PodcastIndexClient(api_key="key", api_secret="secret")
    with pytest.raises(ValueError, match="between 1 and 1000"):
        client.fetch_trending(limit=0)
