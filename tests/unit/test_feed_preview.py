import socket
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from podcast_news_lab.library.feed_preview_api import create_feed_preview_router
from podcast_news_lab.library.feed_preview_service import FeedPreviewService, validate_preview_url

RSS = b"""<rss version="2.0"><channel><title>Preview show</title><item><title>Episode</title>
<pubDate>Tue, 01 Sep 2026 00:00:00 GMT</pubDate><guid>one</guid>
<enclosure url="https://example.org/one.mp3" type="audio/mpeg"/></item></channel></rss>"""


def test_preview_reads_metadata_without_import_or_audio():
    calls = []

    def fetch(url):
        calls.append(url)
        return RSS, url

    app = FastAPI()
    app.include_router(create_feed_preview_router(FeedPreviewService(fetch)))
    response = TestClient(app).post(
        "/api/podcasts/import-preview", json={"url": "https://example.org/feed"}
    )
    assert response.status_code == 200
    assert response.json() == {
        "title": "Preview show",
        "image_url": None,
        "url": "https://example.org/feed",
    }
    assert calls == ["https://example.org/feed"]


def test_invalid_feed_is_error_not_ready():
    with pytest.raises(ValueError, match="Unable to validate"):
        FeedPreviewService(lambda url: (b"not rss", url)).preview("https://example.org/feed")


@pytest.mark.parametrize(
    "url",
    [
        "file:///tmp/feed",
        "https://user:secret@example.org",
        "http://localhost/feed",
        "http://127.0.0.1/feed",
    ],
)
def test_preview_rejects_private_network_and_credentials(monkeypatch, url):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("127.0.0.1", 80))])
    with pytest.raises(ValueError):
        validate_preview_url(url)


@pytest.mark.parametrize("address", ["198.18.1.32", "::ffff:0:c612:120"])
def test_https_public_hostname_supports_macos_fake_dns(monkeypatch, address):
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", (address, 443))])
    validate_preview_url("https://example.org/feed")
    with pytest.raises(ValueError):
        validate_preview_url("http://example.org/feed")
    with pytest.raises(ValueError):
        validate_preview_url("https://198.18.1.32/feed")
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(ValueError):
        validate_preview_url("https://example.org/feed")


def test_preview_stops_after_first_complete_item(monkeypatch):
    import httpx

    from podcast_news_lab.library import feed_preview_service as module

    chunks = []

    class Stream(httpx.SyncByteStream):
        def __iter__(self):
            chunks.append("first")
            yield RSS
            chunks.append("archive")
            yield b"x" * 20_000_000

    original = httpx.Client
    transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=Stream()))
    monkeypatch.setattr(module, "validate_preview_url", lambda url: None)
    monkeypatch.setattr(
        module.httpx, "Client", lambda **kwargs: original(transport=transport, **kwargs)
    )
    result = module.FeedPreviewService().preview("https://example.org/feed")
    assert result["title"] == "Preview show"
    assert chunks == ["first"]


def test_a_chunk_ending_inside_a_character_does_not_garble_chinese_text(monkeypatch):
    import httpx

    from podcast_news_lab.feeds.rss import channel_description
    from podcast_news_lab.library import feed_preview_service as module

    feed = (
        "<?xml version='1.0' encoding='UTF-8'?><rss version='2.0'><channel>"
        "<title>每天拿个铁</title><description>欢迎来到由两位好朋友建立的聊天播客</description>"
        "<item><title>第一期</title></item><item><title>第二期：拿铁</title></item>"
    ).encode()
    # The network chunk ends two bytes into the three-byte "拿".
    cut = feed.index("拿铁</title></item>".encode()) + 2

    class Stream(httpx.SyncByteStream):
        def __iter__(self):
            yield feed[:cut]

    original = httpx.Client
    transport = httpx.MockTransport(lambda request: httpx.Response(200, stream=Stream()))
    monkeypatch.setattr(module, "validate_preview_url", lambda url: None)
    monkeypatch.setattr(
        module.httpx, "Client", lambda **kwargs: original(transport=transport, **kwargs)
    )
    content, _url = module.fetch_preview_bytes("https://example.org/feed")
    assert content.endswith(b"</item>") and content.decode("utf-8")
    assert channel_description(content) == "欢迎来到由两位好朋友建立的聊天播客"


def test_preview_redirect_is_revalidated(monkeypatch):
    import httpx

    from podcast_news_lab.library import feed_preview_service as module

    checked = []

    def validate(url):
        checked.append(url)
        if "127.0.0.1" in url:
            raise ValueError("private address")

    original = httpx.Client
    transport = httpx.MockTransport(
        lambda request: httpx.Response(302, headers={"location": "http://127.0.0.1/feed"})
    )
    monkeypatch.setattr(module, "validate_preview_url", validate)
    monkeypatch.setattr(
        module.httpx, "Client", lambda **kwargs: original(transport=transport, **kwargs)
    )
    with pytest.raises(ValueError, match="Unable to validate"):
        module.FeedPreviewService().preview("https://example.org/feed")
    assert checked == ["https://example.org/feed", "http://127.0.0.1/feed"]
