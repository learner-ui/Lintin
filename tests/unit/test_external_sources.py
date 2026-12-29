from __future__ import annotations

import json

import pytest

from podcast_news_lab.feeds.external import (
    ExternalSourceError,
    fetch_youtube,
    parse_xiaoyuzhou_html,
    validate_external_url,
    youtube_video_id,
)


def test_xiaoyuzhou_episode_uses_public_page_metadata() -> None:
    next_data = {
        "props": {
            "pageProps": {
                "episode": {
                    "eid": "episode-1",
                    "title": "公开单集",
                    "description": "节目说明",
                    "shownotes": (
                        '<p>第一段 <a href="https://example.test/source">来源</a></p>'
                        '<p><img src="https://image.xyzcdn.net/shownotes.jpg" alt="图解"></p>'
                    ),
                    "duration": 321,
                    "image": {"picUrl": "https://image.xyzcdn.net/episode-cover.png"},
                    "pubDate": "2026-08-21T01:02:03.000Z",
                    "enclosure": {"url": "https://media.xyzcdn.net/audio.m4a"},
                    "media": {
                        "size": 12345,
                        "mimeType": "audio/mp4",
                        "source": {
                            "mode": "PUBLIC",
                            "url": "https://media.xyzcdn.net/audio.m4a",
                        },
                    },
                    "podcast": {
                        "pid": "podcast-1",
                        "title": "公开播客",
                        "author": "主播",
                        "description": "播客说明",
                        "image": {"picUrl": "https://image.xyzcdn.net/cover.jpg"},
                        "episodeCount": 9,
                    },
                }
            }
        }
    }
    html = (
        '<script id="__NEXT_DATA__" type="application/json">'
        + json.dumps(next_data, ensure_ascii=False)
        + "</script>"
    )

    result = parse_xiaoyuzhou_html("https://www.xiaoyuzhoufm.com/episode/episode-1", html, 20)

    assert result.podcast.feed_url == "https://www.xiaoyuzhoufm.com/podcast/podcast-1"
    assert result.available_count == 9
    assert result.episodes[0].episode_key == "xiaoyuzhou:episode-1"
    assert result.episodes[0].enclosure_url == "https://media.xyzcdn.net/audio.m4a"
    assert result.episodes[0].enclosure_declared_length == 12345
    assert result.episodes[0].description.startswith("<p>第一段")
    assert "shownotes.jpg" in result.episodes[0].description
    assert result.episodes[0].description != "节目说明"
    assert result.episodes[0].image_url == "https://image.xyzcdn.net/episode-cover.png"


def test_xiaoyuzhou_episode_falls_back_to_plain_description() -> None:
    payload = {
        "props": {
            "pageProps": {
                "episode": {
                    "eid": "episode-fallback",
                    "title": "纯文本单集",
                    "description": "仅有节目说明",
                    "duration": 12,
                    "pubDate": "2026-08-21T01:02:03.000Z",
                    "enclosure": {"url": "https://media.xyzcdn.net/fallback.m4a"},
                    "media": {"source": {"mode": "PUBLIC"}},
                    "podcast": {"pid": "podcast-1", "title": "公开播客"},
                }
            }
        }
    }
    html = f'<script id="__NEXT_DATA__">{json.dumps(payload, ensure_ascii=False)}</script>'

    result = parse_xiaoyuzhou_html(
        "https://www.xiaoyuzhoufm.com/episode/episode-fallback", html, 20
    )

    assert result.episodes[0].description == "仅有节目说明"


def test_xiaoyuzhou_private_media_is_rejected() -> None:
    payload = {
        "props": {
            "pageProps": {
                "episode": {
                    "eid": "private-1",
                    "title": "Private",
                    "pubDate": "2026-08-21T00:00:00Z",
                    "enclosure": {"url": "https://media.xyzcdn.net/private.m4a"},
                    "media": {
                        "source": {
                            "mode": "PRIVATE",
                            "url": "https://media.xyzcdn.net/private.m4a",
                        }
                    },
                    "podcast": {"pid": "pod-1", "title": "Private podcast"},
                }
            }
        }
    }
    html = f'<script id="__NEXT_DATA__">{json.dumps(payload)}</script>'

    with pytest.raises(ExternalSourceError, match="Private Xiaoyuzhou"):
        parse_xiaoyuzhou_html("https://www.xiaoyuzhoufm.com/episode/private-1", html, 20)


def test_youtube_channel_metadata_preserves_video_identity() -> None:
    def extractor(url: str, limit: int):
        assert url == "https://youtube.com/@channel"
        assert limit == 2
        return {
            "channel": "Reference channel",
            "channel_url": "https://www.youtube.com/channel/channel-id",
            "playlist_count": 5,
            "thumbnails": [{"url": "https://img.youtube.com/cover.jpg"}],
            "entries": [
                {
                    "id": "aaaaaaaaaa1",
                    "title": "First video",
                    "upload_date": "20260821",
                    "duration": 120,
                },
                {
                    "id": "aaaaaaaaaa2",
                    "title": "Second video",
                    "timestamp": 1787270400,
                },
            ],
        }

    result = fetch_youtube("https://youtube.com/@channel", 2, extractor=extractor)

    assert result.available_count == 5
    assert result.podcast.feed_url == "https://www.youtube.com/channel/channel-id"
    assert [item.episode_key for item in result.episodes] == [
        "youtube:aaaaaaaaaa1",
        "youtube:aaaaaaaaaa2",
    ]
    assert result.episodes[0].enclosure_type == "video/youtube"
    assert result.episodes[0].episode_url == "https://www.youtube.com/watch?v=aaaaaaaaaa1"


def test_youtube_nested_channel_tabs_yield_videos_not_playlists() -> None:
    def videos():
        yield {"id": "m9YZsVt85pM", "title": "Actual video", "upload_date": "20260918"}
        raise AssertionError("must stop consuming at the requested limit")

    payload = {
        "channel": "Channel",
        "channel_url": "https://www.youtube.com/channel/example",
        "entries": [
            None,
            {"_type": "playlist", "id": "tab", "title": "Channel - Videos", "entries": videos()},
        ],
    }
    result = fetch_youtube(
        "https://www.youtube.com/channel/example", 1, extractor=lambda *args: payload
    )
    assert [episode.title for episode in result.episodes] == ["Actual video"]
    assert result.episodes[0].episode_key == "youtube:m9YZsVt85pM"


def test_youtube_empty_channel_tab_is_not_an_episode() -> None:
    with pytest.raises(ExternalSourceError, match="no importable public videos"):
        fetch_youtube(
            "https://www.youtube.com/channel/example",
            1,
            extractor=lambda *args: {"_type": "playlist", "id": "tab", "title": "Channel - Videos"},
        )


def test_youtube_channel_id_cannot_be_a_video_even_without_type() -> None:
    with pytest.raises(ExternalSourceError, match="no importable public videos"):
        fetch_youtube(
            "https://www.youtube.com/channel/example",
            1,
            extractor=lambda *args: {"id": "UC" + "a" * 22, "title": "Channel - Shorts"},
        )


@pytest.mark.parametrize(
    "url",
    [
        "https://youtube.com/channel/channel-id",
        "https://youtube.com/@channel-name",
        "https://youtube.com/watch?v=video-id",
        "https://youtu.be/video-id",
        "https://xiaoyuzhoufm.com/podcast/podcast-id",
        "https://xiaoyuzhoufm.com/episode/episode-id",
    ],
)
def test_documented_external_urls_are_accepted(url: str) -> None:
    assert validate_external_url(url) in {"youtube", "xiaoyuzhou"}


def test_unsupported_youtube_page_is_rejected() -> None:
    with pytest.raises(ExternalSourceError, match="channel, @handle, watch"):
        validate_external_url("https://youtube.com/results?search_query=podcast")


def test_youtube_video_id_only_accepts_supported_video_urls() -> None:
    assert youtube_video_id("https://youtube.com/watch?v=Fuj-davSvdM") == "Fuj-davSvdM"
    assert youtube_video_id("https://youtu.be/Fuj-davSvdM?t=20") == "Fuj-davSvdM"
    assert youtube_video_id("https://youtube.com/@channel-name") is None
    assert youtube_video_id("https://youtube.com.example.com/watch?v=Fuj-davSvdM") is None
    assert youtube_video_id("javascript:alert(1)") is None


@pytest.mark.parametrize(
    "url",
    [
        "ftp://youtube.com/watch?v=video-id",
        "https://user:pass@youtube.com/watch?v=video-id",
        "https://xiaoyuzhoufm.com:8080/episode/episode-id",
        "https://[xiaoyuzhoufm.com/episode/episode-id",
        "https://youtube.com/channel/",
        "https://xiaoyuzhoufm.com/episode/",
        "https://youtube.com.example.com/watch?v=video-id",
    ],
)
def test_invalid_or_spoofed_external_urls_are_rejected(url: str) -> None:
    with pytest.raises(ExternalSourceError):
        validate_external_url(url)


@pytest.mark.parametrize("offset", [0, 40])
def test_youtube_channel_import_requests_full_metadata_without_media(monkeypatch, offset) -> None:
    import yt_dlp

    from podcast_news_lab.feeds.external import _default_youtube_extractor

    class Client:
        def __init__(self, options):
            assert options["extract_flat"] == "in_playlist"
            assert options["skip_download"] is True
            assert options["playliststart"] == offset + 1
            assert options["playlistend"] == offset + 3

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def extract_info(self, url, download):
            assert download is False
            return {"entries": [{"id": "video", "description": "Partial card"}]}

    monkeypatch.setattr(yt_dlp, "YoutubeDL", Client)
    def enrich(payload, *, offset):
        assert payload["entries"][0]["description"] == "Partial card"
        payload["entries"][0]["description"] = "Full\n\ntext"
        return payload
    monkeypatch.setattr("podcast_news_lab.feeds.youtube_channel_metadata.enrich_channel", enrich)
    assert (
        _default_youtube_extractor("https://www.youtube.com/@example/videos", 3, offset=offset)[
            "entries"
        ][0]["description"]
        == "Full\n\ntext"
    )


def test_a_browser_read_youtube_video_keeps_only_clean_fields_from_youtube_hosts(tmp_path) -> None:
    from podcast_news_lab.config import AppConfig, StorageConfig
    from podcast_news_lab.db import Database
    from podcast_news_lab.feeds.external import youtube_browser_payload
    from podcast_news_lab.pipelines import corpus

    url = "https://youtu.be/2reQut8WNGc?si=share"
    payload = youtube_browser_payload(
        url,
        {
            "title": "  一期\u0000节目\n标题  ",
            "author_name": "频道",
            "author_url": "https://www.youtube.com/@channel",
            "thumbnail_url": "https://i.ytimg.com/vi/2reQut8WNGc/hqdefault.jpg",
        },
    )
    assert payload["id"] == "2reQut8WNGc", "the id comes from the URL, not the browser"
    assert payload["title"] == "一期节目 标题"
    assert payload["channel_url"] == "https://www.youtube.com/@channel"
    assert payload["thumbnail"] == "https://i.ytimg.com/vi/2reQut8WNGc/hqdefault.jpg"
    spoofed = youtube_browser_payload(
        url,
        {
            "title": "x",
            "author_url": "https://evil.example/@channel",
            "thumbnail_url": "http://i.ytimg.com/x.jpg",
        },
    )
    assert spoofed["channel_url"] is None and spoofed["thumbnail"] is None
    assert spoofed["channel"] == "YouTube"
    for bad_url, metadata in (
        ("https://www.youtube.com/@channel", {"title": "x"}),
        (url, {"title": "\u0000 "}),
    ):
        with pytest.raises(ExternalSourceError):
            youtube_browser_payload(bad_url, metadata)

    # The import uses those fields and never asks the network for YouTube.
    db = Database(tmp_path / "import.sqlite3")
    db.migrate()
    config = AppConfig(storage=StorageConfig(root=tmp_path, database=db.path))

    def unreachable(*_args, **_kwargs):
        raise AssertionError("the server cannot reach YouTube")

    original = corpus.fetch_external_source
    corpus.fetch_external_source = unreachable
    try:
        feed, rows, _, _ = corpus.ingest_metadata(
            url, 20, config, db, youtube_metadata={"title": "一期节目", "author_name": "频道"}
        )
    finally:
        corpus.fetch_external_source = original
    assert feed.podcast.title == "频道"
    imported = [(row["title"], row["enclosure_type"]) for row in rows]
    assert imported == [("一期节目", "video/youtube")]
