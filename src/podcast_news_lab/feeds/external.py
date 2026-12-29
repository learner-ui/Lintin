from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Iterable
from datetime import UTC, datetime
from html.parser import HTMLParser
from itertools import islice
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

from podcast_news_lab.network import (
    OutboundURLRejected,
    open_validated_stream,
    validate_outbound_url_syntax,
)
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord

YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}
XIAOYUZHOU_HOSTS = {"xiaoyuzhoufm.com", "www.xiaoyuzhoufm.com"}


class ExternalSourceError(RuntimeError):
    """A supported public source could not be resolved into importable metadata."""


class _NextDataParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._inside = False
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "script" and values.get("id") == "__NEXT_DATA__":
            self._inside = True

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._inside:
            self._inside = False

    def handle_data(self, data: str) -> None:
        if self._inside:
            self.parts.append(data)


def _host(value: str) -> str:
    return (urlsplit(value.strip()).hostname or "").lower()


def is_youtube_url(value: str) -> bool:
    return _host(value) in YOUTUBE_HOSTS


def is_xiaoyuzhou_url(value: str) -> bool:
    return _host(value) in XIAOYUZHOU_HOSTS


def youtube_video_id(value: str | None) -> str | None:
    """Return a normalized public YouTube video id for supported watch URLs."""
    if not value:
        return None
    parsed = urlsplit(value.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in {"http", "https"} or host not in YOUTUBE_HOSTS:
        return None
    if host == "youtu.be":
        candidate = parsed.path.strip("/").split("/", 1)[0]
    elif parsed.path.rstrip("/") == "/watch":
        candidate = parse_qs(parsed.query).get("v", [""])[0].strip()
    else:
        return None
    if not candidate or not all(
        character.isalnum() or character in "-_" for character in candidate
    ):
        return None
    return candidate


def external_source_kind(value: str) -> str | None:
    if is_youtube_url(value):
        return "youtube"
    if is_xiaoyuzhou_url(value):
        return "xiaoyuzhou"
    return None


def validate_external_url(value: str) -> str:
    try:
        parsed = validate_outbound_url_syntax(value.strip())
    except OutboundURLRejected as exc:
        raise ExternalSourceError("Use a public HTTP or HTTPS URL without credentials") from exc
    host = (parsed.hostname or "").lower()
    path = parsed.path.rstrip("/")
    if host in YOUTUBE_HOSTS:
        valid = (
            (host == "youtu.be" and youtube_video_id(value) is not None)
            or (path.startswith("/channel/") and bool(path.removeprefix("/channel/")))
            or (path.startswith("/@") and bool(path.removeprefix("/@")))
            or (path == "/watch" and youtube_video_id(value) is not None)
        )
        if not valid:
            raise ExternalSourceError("Use a YouTube channel, @handle, watch, or youtu.be URL")
        return "youtube"
    if host in XIAOYUZHOU_HOSTS:
        valid = any(
            path.startswith(prefix) and bool(path.removeprefix(prefix))
            for prefix in ("/podcast/", "/episode/")
        )
        if not valid:
            raise ExternalSourceError("Use a Xiaoyuzhou podcast or episode URL")
        return "xiaoyuzhou"
    raise ExternalSourceError("URL is not a supported external source")


def _published(value: Any) -> datetime:
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(float(value), tz=UTC)
    if isinstance(value, str) and value.strip():
        clean = value.strip()
        if len(clean) == 8 and clean.isdigit():
            return datetime.strptime(clean, "%Y%m%d").replace(tzinfo=UTC)
        parsed = datetime.fromisoformat(clean.replace("Z", "+00:00"))
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
    return datetime.now(UTC)


def _image_url(payload: dict[str, Any]) -> str | None:
    image = payload.get("image")
    if isinstance(image, dict) and isinstance(image.get("picUrl"), str):
        return str(image["picUrl"])
    thumbnails = payload.get("thumbnails")
    if isinstance(thumbnails, list):
        for item in reversed(thumbnails):
            if isinstance(item, dict) and isinstance(item.get("url"), str):
                return str(item["url"])
    thumbnail = payload.get("thumbnail")
    return str(thumbnail) if isinstance(thumbnail, str) else None


def _stable_hash(*values: Any) -> str:
    return hashlib.sha256(
        json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def _youtube_channel_image(payload: dict[str, Any]) -> str | None:
    # yt-dlp's channel list includes banners and avatars. Only an identified
    # avatar belongs on the podcast; an episode poster is not channel artwork.
    for item in reversed(payload.get("thumbnails") or []):
        if not isinstance(item, dict) or not isinstance(item.get("url"), str):
            continue
        if item.get("id") == "avatar_uncropped" or (
            item.get("width") and item.get("width") == item.get("height")
        ):
            return item["url"]
    return None


def _xiaoyuzhou_episode(payload: dict[str, Any]) -> EpisodeRecord:
    episode_id = str(payload.get("eid") or payload.get("id") or "").strip()
    title = str(payload.get("title") or "").strip()
    enclosure = payload.get("enclosure") if isinstance(payload.get("enclosure"), dict) else {}
    media = payload.get("media") if isinstance(payload.get("media"), dict) else {}
    source = media.get("source") if isinstance(media.get("source"), dict) else {}
    enclosure_url = str(enclosure.get("url") or source.get("url") or "").strip()
    if not episode_id or not title or not enclosure_url.startswith("https://"):
        raise ExternalSourceError("Xiaoyuzhou episode has no public audio metadata")
    try:
        validate_outbound_url_syntax(enclosure_url)
    except OutboundURLRejected as exc:
        raise ExternalSourceError("Xiaoyuzhou episode has no public audio metadata") from exc
    if source and str(source.get("mode") or "PUBLIC") != "PUBLIC":
        raise ExternalSourceError("Private Xiaoyuzhou media cannot be imported")
    published = _published(payload.get("pubDate") or payload.get("datePublished"))
    mime_type = media.get("mimeType") or "audio/mp4"
    size = media.get("size")
    # Xiaoyuzhou publishes both a flattened text description and the original
    # rich Shownotes document. Preserve the source document so the HTTP layer's
    # allowlist sanitizer can retain paragraphs, links, and safe images.
    description = str(payload.get("shownotes") or payload.get("description") or "")
    return EpisodeRecord(
        image_url=_image_url(payload),
        guid=f"xiaoyuzhou:{episode_id}",
        episode_key=f"xiaoyuzhou:{episode_id}",
        title=title,
        published_at=published,
        description=description,
        duration_seconds=float(payload["duration"]) if payload.get("duration") else None,
        enclosure_url=enclosure_url,
        enclosure_type=str(mime_type),
        enclosure_declared_length=int(size) if isinstance(size, (int, float)) else None,
        episode_url=f"https://www.xiaoyuzhoufm.com/episode/{episode_id}",
        explicit=None,
        rss_item_hash=_stable_hash(
            episode_id,
            title,
            published.isoformat(),
            enclosure_url,
            description,
            _image_url(payload),
        ),
    )


def parse_xiaoyuzhou_html(url: str, content: str, limit: int) -> FeedResult:
    validate_external_url(url)
    parser = _NextDataParser()
    parser.feed(content)
    try:
        next_data = json.loads("".join(parser.parts))
        page_props = next_data["props"]["pageProps"]
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        raise ExternalSourceError("Xiaoyuzhou page has no readable public metadata") from exc

    if isinstance(page_props.get("podcast"), dict):
        podcast = page_props["podcast"]
        raw_episodes = podcast.get("episodes") or []
    elif isinstance(page_props.get("episode"), dict):
        raw_episode = page_props["episode"]
        podcast = raw_episode.get("podcast") or {}
        raw_episodes = [raw_episode]
    else:
        raise ExternalSourceError("Xiaoyuzhou page contains no podcast or episode")

    podcast_id = str(podcast.get("pid") or "").strip()
    title = str(podcast.get("title") or "").strip()
    if not podcast_id or not title:
        raise ExternalSourceError("Xiaoyuzhou podcast identity is incomplete")
    episodes = [
        _xiaoyuzhou_episode(item) for item in list(raw_episodes)[:limit] if isinstance(item, dict)
    ]
    if not episodes:
        raise ExternalSourceError("Xiaoyuzhou source has no public episodes")
    feed_url = f"https://www.xiaoyuzhoufm.com/podcast/{podcast_id}"
    record = PodcastRecord(
        title=title,
        author=str(podcast.get("author") or "") or None,
        description=str(podcast.get("description") or "") or None,
        image_url=_image_url(podcast),
        feed_url=feed_url,
        resolved_at=datetime.now(UTC),
        raw_lookup_json=json.dumps(
            {"provider": "xiaoyuzhou-public-page", "source_url": url},
            ensure_ascii=False,
            separators=(",", ":"),
        ),
    )
    available = podcast.get("episodeCount")
    return FeedResult(
        podcast=record,
        episodes=episodes,
        requested_count=limit,
        available_count=int(available) if isinstance(available, int) else len(episodes),
    )


def fetch_xiaoyuzhou(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
    headers = {"User-Agent": "podcast-news-lab/0.1 (+personal research)"}
    try:
        with open_validated_stream(url, headers=headers, timeout=timeout_seconds) as (
            response, final_url,
        ):
            response.raise_for_status()
            response.read()
            return parse_xiaoyuzhou_html(final_url, response.text, limit)
    except (OutboundURLRejected, OSError, httpx.HTTPError) as exc:
        raise ExternalSourceError("Xiaoyuzhou page request failed") from exc


YoutubeExtractor = Callable[[str, int], dict[str, Any]]


def _default_youtube_extractor(url: str, limit: int, *, offset: int = 0) -> dict[str, Any]:
    try:
        import yt_dlp
    except ImportError as exc:  # pragma: no cover - dependency guard for partial installs
        raise ExternalSourceError("YouTube import requires the yt-dlp package") from exc
    channel_collection = youtube_video_id(url) is None
    if channel_collection and urlsplit(url).path.rstrip("/").split("/")[-1] not in {
        "videos",
        "shorts",
        "streams",
    }:
        parsed = urlsplit(url)
        url = parsed._replace(
            path=parsed.path.rstrip("/") + "/videos", query="", fragment=""
        ).geturl()
    options = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        # Channel listings do not need playback-format extraction for every item.
        # Exact dates and full descriptions are enriched from bounded public pages below.
        "extract_flat": "in_playlist" if channel_collection else False,
        "playliststart": offset + 1,
        "playlistend": offset + limit,
        "socket_timeout": 20,
        "retries": 2,
        "extractor_retries": 2,
    }
    try:
        with yt_dlp.YoutubeDL(options) as client:
            payload = client.extract_info(url, download=False)
    except yt_dlp.utils.DownloadError as exc:
        raise ExternalSourceError(f"YouTube metadata request failed: {exc}") from exc
    if not isinstance(payload, dict):
        raise ExternalSourceError("YouTube returned no readable metadata")
    if channel_collection:
        from podcast_news_lab.feeds.youtube_channel_metadata import enrich_channel

        try:
            parts = urlsplit(url).path.strip("/").split("/")
            if parts[0] == "channel" and payload.get("channel_id") != parts[1]:
                raise ValueError("YouTube channel identity mismatch")
            payload = enrich_channel(payload, offset=offset)
        except ValueError as exc:
            raise ExternalSourceError(str(exc)) from exc
    return payload


def _clean_text(value: Any, limit: int) -> str:
    text = "".join(
        character if character.isprintable() else (" " if character.isspace() else "")
        for character in str(value or "")
    )
    return " ".join(text.split())[:limit]


def _https_url_on(value: Any, hosts: tuple[str, ...]) -> str | None:
    if not isinstance(value, str) or len(value) > 500:
        return None
    parsed = urlsplit(value.strip())
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or parsed.username or parsed.password:
        return None
    return value.strip() if any(host == h or host.endswith(f".{h}") for h in hosts) else None


def youtube_browser_payload(url: str, metadata: dict[str, Any]) -> dict[str, Any]:
    """One video as the user's browser read it from YouTube oEmbed, shaped like the yt-dlp
    payload ``fetch_youtube`` reads. The mainland server cannot reach YouTube (user decision
    2026-10-29); the browser's fields are untrusted, so only cleaned, bounded values from
    YouTube's own hosts are kept, and the video id comes from the URL itself."""
    video_id = youtube_video_id(url)
    if video_id is None:
        raise ExternalSourceError("Only a single YouTube video can be imported this way")
    title = _clean_text(metadata.get("title"), 300)
    if not title:
        raise ExternalSourceError("The YouTube video has no title")
    channel = _clean_text(metadata.get("author_name"), 200) or "YouTube"
    return {
        "id": video_id,
        "title": title,
        "webpage_url": f"https://www.youtube.com/watch?v={video_id}",
        "channel": channel,
        "uploader": channel,
        "channel_url": _https_url_on(metadata.get("author_url"), ("youtube.com",)),
        "thumbnail": _https_url_on(metadata.get("thumbnail_url"), ("ytimg.com",)),
    }


def _youtube_entries(payload: dict[str, Any]) -> Iterable[dict[str, Any]]:
    entries = payload.get("entries")
    if entries is None:
        # Channel tabs are nested playlists, never playable episode records.
        if payload.get("_type") not in {"playlist", "multi_video", "url", "url_transparent"}:
            yield payload
        return
    for item in entries:
        if isinstance(item, dict):
            yield from _youtube_entries(item)


def fetch_youtube(
    url: str,
    limit: int,
    *,
    extractor: YoutubeExtractor = _default_youtube_extractor,
) -> FeedResult:
    validate_external_url(url)
    payload = extractor(url, limit)
    entries = list(islice(_youtube_entries(payload), max(0, limit)))
    episodes: list[EpisodeRecord] = []
    for item in entries:
        video_id = str(item.get("id") or "").strip()
        title = str(item.get("title") or "").strip()
        if not re.fullmatch(r"[a-zA-Z0-9_-]{11}", video_id) or not title:
            continue
        published = _published(
            item.get("timestamp") or item.get("release_timestamp") or item.get("upload_date")
        )
        episode_url = f"https://www.youtube.com/watch?v={video_id}"
        episodes.append(
            EpisodeRecord(
                image_url=_image_url(item),
                guid=f"youtube:{video_id}",
                episode_key=f"youtube:{video_id}",
                title=title,
                published_at=published,
                description=str(item.get("description") or ""),
                duration_seconds=(
                    float(item["duration"])
                    if isinstance(item.get("duration"), (int, float))
                    else None
                ),
                enclosure_url=episode_url,
                enclosure_type="video/youtube",
                enclosure_declared_length=None,
                episode_url=episode_url,
                explicit=None,
                rss_item_hash=_stable_hash(video_id, title, published.isoformat()),
            )
        )
    if not episodes:
        raise ExternalSourceError("YouTube source has no importable public videos")
    channel = str(
        payload.get("channel")
        or payload.get("uploader")
        or entries[0].get("channel")
        or entries[0].get("uploader")
        or payload.get("title")
        or "YouTube"
    ).strip()
    channel_url = str(
        payload.get("channel_url")
        or payload.get("uploader_url")
        or entries[0].get("channel_url")
        or url
    )
    return FeedResult(
        podcast=PodcastRecord(
            title=channel,
            author=channel,
            description=str(payload.get("description") or "") or None,
            image_url=_youtube_channel_image(payload),
            feed_url=channel_url,
            resolved_at=datetime.now(UTC),
            raw_lookup_json=json.dumps(
                {"provider": "youtube-yt-dlp", "source_url": url},
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        ),
        episodes=episodes,
        requested_count=limit,
        available_count=int(payload.get("playlist_count") or len(episodes)),
    )


def fetch_external_source(url: str, limit: int, *, timeout_seconds: float = 30) -> FeedResult:
    kind = validate_external_url(url)
    if kind == "youtube":
        return fetch_youtube(url, limit)
    return fetch_xiaoyuzhou(url, limit, timeout_seconds=timeout_seconds)
