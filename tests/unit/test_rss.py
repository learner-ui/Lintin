from __future__ import annotations

import socket

import httpx
import respx

from podcast_news_lab.feeds.rss import (
    canonical_url,
    fetch_rss,
    fetch_rss_conditionally,
    parse_duration,
    parse_rss_bytes,
)


def _feed() -> bytes:
    return b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
  <channel>
    <title>Fixture Podcast</title>
    <description>Fixture</description>
    <item>
      <title>Old</title><guid>same-guid</guid>
      <pubDate>Mon, 01 Jun 2026 08:00:00 +0800</pubDate>
      <enclosure url="https://cdn.example.com/old.mp3" length="100" type="audio/mpeg"/>
      <itunes:duration>10:00</itunes:duration>
    </item>
    <item>
      <title>Newest</title><guid>new-guid</guid>
      <pubDate>Wed, 03 Jun 2026 08:00:00 +0800</pubDate>
      <enclosure url="https://cdn.example.com/new.mp3" length="200" type="audio/mpeg"/>
      <itunes:duration>00:12:30</itunes:duration>
    </item>
    <item>
      <title>Duplicate old</title><guid>same-guid</guid>
      <pubDate>Tue, 02 Jun 2026 08:00:00 +0800</pubDate>
      <enclosure url="https://cdn.example.com/duplicate.mp3" type="audio/mpeg"/>
    </item>
    <item>
      <title>Fallback</title>
      <pubDate>Tue, 02 Jun 2026 09:00:00 +0800</pubDate>
      <enclosure url="https://CDN.example.com:443//fallback.mp3#fragment" type="audio/mpeg"/>
    </item>
  </channel>
</rss>"""


def test_rss_sort_dedupe_and_nonempty_fallback_key() -> None:
    result = parse_rss_bytes(_feed(), "https://example.com/feed.xml", requested_count=3)
    assert result.available_count == 3
    assert [episode.title for episode in result.episodes] == ["Newest", "Fallback", "Old"]
    assert result.episodes[1].guid is None
    assert result.episodes[1].episode_key.startswith("sha256:")
    assert len({episode.episode_key for episode in result.episodes}) == 3
    assert all(episode.published_at.tzinfo for episode in result.episodes)


def test_rss_limit_is_selection_not_available_count() -> None:
    result = parse_rss_bytes(_feed(), "https://example.com/feed.xml", requested_count=2)
    assert result.available_count == 3
    assert len(result.episodes) == 2


def test_duration_and_canonical_url() -> None:
    assert parse_duration("01:02:03") == 3723
    assert parse_duration("12:30") == 750
    assert parse_duration("90") == 90
    assert parse_duration("unknown") is None
    assert canonical_url("HTTPS://Example.COM:443//a///b.mp3#x") == "https://example.com/a/b.mp3"


@respx.mock
def test_conditional_rss_fetch_returns_validators_with_parsed_feed() -> None:
    route = respx.get("https://example.com/feed.xml").mock(
        return_value=httpx.Response(
            200,
            content=_feed(),
            headers={
                "ETag": '"feed-v1"',
                "Last-Modified": "Wed, 03 Jun 2026 00:00:00 GMT",
            },
        )
    )

    result = fetch_rss_conditionally(
        "https://example.com/feed.xml",
        requested_count=2,
    )

    assert result.feed is not None
    assert [episode.title for episode in result.feed.episodes] == ["Newest", "Fallback"]
    assert result.status_code == 200
    assert result.etag == '"feed-v1"'
    assert result.last_modified == "Wed, 03 Jun 2026 00:00:00 GMT"
    assert result.not_modified is False
    assert "if-none-match" not in route.calls[0].request.headers
    assert "if-modified-since" not in route.calls[0].request.headers


@respx.mock
def test_conditional_rss_fetch_sends_validators_and_accepts_304() -> None:
    route = respx.get("https://example.com/feed.xml").mock(
        return_value=httpx.Response(304)
    )

    result = fetch_rss_conditionally(
        "https://example.com/feed.xml",
        requested_count=2,
        etag='"feed-v1"',
        last_modified="Wed, 03 Jun 2026 00:00:00 GMT",
    )

    assert result.feed is None
    assert result.status_code == 304
    assert result.etag == '"feed-v1"'
    assert result.last_modified == "Wed, 03 Jun 2026 00:00:00 GMT"
    assert result.not_modified is True
    assert route.calls[0].request.headers["if-none-match"] == '"feed-v1"'
    assert (
        route.calls[0].request.headers["if-modified-since"]
        == "Wed, 03 Jun 2026 00:00:00 GMT"
    )


@respx.mock
def test_a_caller_can_cap_retries_on_a_feed_that_never_answers(monkeypatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *args, **kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )
    # A DNS-poisoned host on the server: the connection never completes.
    route = respx.get("https://blocked.example.com/feed.xml").mock(
        side_effect=httpx.ConnectTimeout("no answer")
    )
    try:
        fetch_rss("https://blocked.example.com/feed.xml", 2, timeout_seconds=1, attempts=1)
    except httpx.ConnectTimeout:
        pass
    else:
        raise AssertionError("an unreachable feed must fail")
    assert route.call_count == 1
