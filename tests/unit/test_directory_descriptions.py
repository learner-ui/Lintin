"""Descriptions for directory-only podcast results (Apple's search sends none)."""

from __future__ import annotations

import threading

from podcast_news_lab.library import directory_descriptions
from podcast_news_lab.library.directory_descriptions import DirectoryDescriptions


def _rss(description: str) -> bytes:
    return (
        "<?xml version='1.0'?><rss version='2.0'><channel><title>Show</title>"
        f"<description><![CDATA[{description}]]></description>"
        "<item><title>One</title><guid>1</guid></item></channel></rss>"
    ).encode()


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def test_descriptions_are_plain_text_and_cached():
    calls: list[str] = []

    def fetch(url: str) -> tuple[bytes, str]:
        calls.append(url)
        return _rss("<p>Morning <b>coffee</b> &amp; markets</p>"), url

    clock = _Clock()
    descriptions = DirectoryDescriptions(fetch, clock=clock)
    assert descriptions.describe(["https://a.example/feed", "https://a.example/feed"]) == {
        "https://a.example/feed": "Morning coffee & markets"
    }
    assert descriptions.describe(["https://a.example/feed"]) == {
        "https://a.example/feed": "Morning coffee & markets"
    }
    assert calls == ["https://a.example/feed"]
    clock.now = 25 * 3600  # past the day-long cache
    descriptions.describe(["https://a.example/feed"])
    assert calls == ["https://a.example/feed"] * 2


def test_a_slow_feed_misses_this_search_and_fills_the_next():
    release = threading.Event()

    def fetch(url: str) -> tuple[bytes, str]:
        if url.endswith("slow"):
            release.wait(5)
        return _rss(f"about {url[-4:]}"), url

    descriptions = DirectoryDescriptions(fetch, budget_seconds=0.2)
    first = descriptions.describe(["https://x.example/fast", "https://x.example/slow"])
    assert first == {"https://x.example/fast": "about fast"}
    release.set()
    # The next search reuses the fetch already in flight instead of starting another.
    assert descriptions.describe(["https://x.example/slow"]) == {
        "https://x.example/slow": "about slow"
    }


def test_failures_and_empty_channels_are_retried_only_after_a_short_wait(caplog):
    calls: list[str] = []

    def fetch(url: str) -> tuple[bytes, str]:
        calls.append(url)
        if "broken" in url:
            raise ValueError("RSS preview requires a public network address")
        return _rss(""), url

    clock = _Clock()
    descriptions = DirectoryDescriptions(fetch, clock=clock)
    urls = ["https://b.example/broken?token=secret", "https://b.example/empty"]
    assert descriptions.describe(urls) == {}
    assert descriptions.describe(urls) == {}
    assert len(calls) == 2
    assert "secret" not in caplog.text, "feed URLs can carry private tokens"
    clock.now = 11 * 60
    descriptions.describe(urls)
    assert len(calls) == 4


def test_http_feeds_are_read_over_https_first(monkeypatch):
    attempts: list[str] = []

    def fetch(url: str, **kwargs: object) -> tuple[bytes, str]:
        attempts.append(url)
        if "https://" in url and "plain" in url:
            raise ValueError("no TLS on this host")
        return _rss("show notes"), url

    monkeypatch.setattr(directory_descriptions, "fetch_preview_bytes", fetch)
    descriptions = DirectoryDescriptions()
    found = descriptions.describe(["http://www.ximalaya.com/album/1.xml", "http://plain.example/f"])
    assert found == {
        "http://www.ximalaya.com/album/1.xml": "show notes",
        "http://plain.example/f": "show notes",
    }, "keyed by the URL Apple listed"
    assert sorted(attempts) == [
        "http://plain.example/f",
        "https://plain.example/f",
        "https://www.ximalaya.com/album/1.xml",
    ]
