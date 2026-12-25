import json
import threading
import time

import httpx
import pytest

from podcast_news_lab.feeds.youtube_channel_metadata import enrich_channel, watch_metadata

CHANNEL = "UCSHZKyawb77ixDdsGog4iWA"


def watch(video_id, channel=CHANNEL):
    return "var ytInitialPlayerResponse = " + json.dumps(
        {
            "videoDetails": {
                "videoId": video_id,
                "channelId": channel,
                "title": video_id,
                "lengthSeconds": "120",
                "shortDescription": "Full\n\nShownotes",
                "thumbnail": {"thumbnails": [{"url": "https://i.ytimg.com/cover.jpg"}]},
            },
            "microformat": {"playerMicroformatRenderer": {"publishDate": "2026-08-27T07:00:00Z"}},
        }
    )


def test_exact_metadata_and_wrong_channel_rejected():
    value = watch_metadata(watch("video000001"), "video000001", CHANNEL)
    assert value["description"] == "Full\n\nShownotes"
    assert value["timestamp"] == 1787814000
    assert value["duration"] == 120
    with pytest.raises(ValueError, match="identity"):
        watch_metadata(watch("video000001", "other"), "video000001", CHANNEL)
    with pytest.raises(ValueError):
        watch_metadata(
            watch("video000001").replace("2026-08-27T07:00:00Z", "2 weeks ago"),
            "video000001",
            CHANNEL,
        )


def test_four_way_metadata_retries_without_media_or_skipping_failed_offset():
    active = maximum = 0
    calls = {}
    lock = threading.Lock()

    def handler(request):
        nonlocal active, maximum
        assert request.method == "GET" and request.url.path == "/watch"
        video = request.url.params["v"]
        with lock:
            calls[video] = calls.get(video, 0) + 1
            active += 1
            maximum = max(maximum, active)
        time.sleep(0.015)
        with lock:
            active -= 1
        if video == "video000001" and calls[video] == 1:
            return httpx.Response(503)
        if video == "video000006":
            return httpx.Response(403)
        return httpx.Response(200, text=watch(video))

    entries = [{"id": f"video{i:06d}"} for i in range(12)]
    result = enrich_channel(
        {"channel_id": CHANNEL, "entries": entries},
        offset=40,
        transport=httpx.MockTransport(handler),
    )
    assert maximum == 4
    assert [r["id"] for r in result["entries"]] == [r["id"] for r in entries[:6]]
    assert result["playlist_count"] == 52
    assert calls["video000001"] == 2 and calls["video000006"] == 1
    assert all(r["description"] == "Full\n\nShownotes" for r in result["entries"])


def test_first_failure_stays_retryable():
    with pytest.raises(ValueError, match="temporarily"):
        enrich_channel(
            {"id": CHANNEL, "entries": [{"id": "video000001"}]},
            offset=0,
            transport=httpx.MockTransport(lambda request: httpx.Response(403)),
        )


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {"videoDetails": None},
        {"videoDetails": {"videoId": "video000001", "channelId": CHANNEL}, "microformat": None},
    ],
)
def test_malformed_metadata_has_domain_error(payload):
    with pytest.raises(ValueError):
        watch_metadata(
            "var ytInitialPlayerResponse = " + json.dumps(payload), "video000001", CHANNEL
        )


def test_channel_artwork_uses_avatar_not_banner_or_video_poster():
    from podcast_news_lab.feeds.external import _youtube_channel_image

    assert (
        _youtube_channel_image(
            {
                "thumbnails": [
                    {"id": "avatar_uncropped", "url": "https://example.test/avatar.jpg"},
                    {"width": 1280, "height": 720, "url": "https://example.test/banner.jpg"},
                ]
            }
        )
        == "https://example.test/avatar.jpg"
    )
    assert _youtube_channel_image({"thumbnail": "https://example.test/video.jpg"}) is None
