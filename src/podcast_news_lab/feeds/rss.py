from __future__ import annotations

import hashlib
import json
import re
import socket
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urljoin, urlsplit, urlunsplit

import feedparser
import httpx
from dateutil import parser as date_parser
from tenacity import retry, retry_if_exception, stop_after_attempt, wait_exponential_jitter

from podcast_news_lab.feeds.apple import AppleResolution
from podcast_news_lab.network import (
    OutboundURLRejected,
    open_validated_stream,
    validate_outbound_url,
)
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord


class RSSParseError(RuntimeError):
    """RSS could not be parsed into a usable podcast feed."""


class FeedUnavailableError(RSSParseError):
    """Upstream feed URL returned an HTML/anti-bot block page instead of XML/RSS."""


_HTML_COMMENT_RE = re.compile(r"^\s*(?:<!--.*?-->\s*)*", re.DOTALL)
_ILLEGAL_XML_CHARS_RE = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_BARE_AMP_RE = re.compile(rb"&(?!#[0-9]+;|#x[0-9a-fA-F]+;|[A-Za-z][A-Za-z0-9._-]*;)")
_XML_RAW_BLOCK_RE = re.compile(rb"(<!\[CDATA\[.*?\]\]>|<!--.*?-->)", re.DOTALL)


def _repair_dirty_xml_bytes(content: bytes) -> bytes:
    """Escape bare ampersands outside CDATA sections and XML comments."""
    parts = _XML_RAW_BLOCK_RE.split(content)
    for idx in range(0, len(parts), 2):
        parts[idx] = _BARE_AMP_RE.sub(b"&amp;", parts[idx])
    return b"".join(parts)


def sanitize_rss_bytes(content: bytes) -> bytes:
    """Strip BOM/illegal control bytes, escape bare ampersands, and reject HTML block pages."""
    if content.startswith((b"\xff\xfe", b"\xfe\xff")):
        return content
    cleaned = _ILLEGAL_XML_CHARS_RE.sub(b"", content.lstrip(b"\xef\xbb\xbf \t\r\n"))
    head = cleaned[:4096].decode("utf-8", errors="ignore")
    stripped_head = _HTML_COMMENT_RE.sub("", head).lstrip().lower()
    if (
        stripped_head.startswith(("<!doctype html", "<html"))
        and "<rss" not in stripped_head
        and "<feed" not in stripped_head
        and "<channel" not in stripped_head
    ):
        raise FeedUnavailableError("播客源站暂时无法访问或返回了网页拦截页，无法读取订阅源。")
    return _repair_dirty_xml_bytes(cleaned)


@dataclass(frozen=True)
class RSSFetchResult:
    feed: FeedResult | None
    final_url: str
    status_code: int
    etag: str | None
    last_modified: str | None
    not_modified: bool


def canonical_url(value: str) -> str:
    parsed = urlsplit(value.strip())
    scheme = parsed.scheme.lower()
    hostname = (parsed.hostname or "").lower()
    port = parsed.port
    if port and not ((scheme == "http" and port == 80) or (scheme == "https" and port == 443)):
        netloc = f"{hostname}:{port}"
    else:
        netloc = hostname
    path = re.sub(r"/+", "/", parsed.path) or "/"
    return urlunsplit((scheme, netloc, path, parsed.query, ""))


def normalize_guid(value: str) -> str:
    return " ".join(value.split()).strip()


def parse_duration(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value) if float(value) > 0 else None
    text = str(value).strip()
    if not text:
        return None
    try:
        if ":" not in text:
            result = float(text)
            return result if result > 0 else None
        parts = [float(part) for part in text.split(":")]
    except ValueError:
        return None
    if len(parts) == 2:
        result = parts[0] * 60 + parts[1]
    elif len(parts) == 3:
        result = parts[0] * 3600 + parts[1] * 60 + parts[2]
    else:
        return None
    return result if result > 0 else None


def parse_published(value: Any) -> datetime:
    if not value:
        raise ValueError("RSS item has no publication date")
    parsed = date_parser.parse(str(value))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _enclosure(entry: Any) -> tuple[str, str | None, int | None]:
    enclosures = entry.get("enclosures") or []
    enclosure = enclosures[0] if enclosures else {}
    url = enclosure.get("href") or enclosure.get("url")
    if not url:
        links = entry.get("links") or []
        enclosure = next((link for link in links if link.get("rel") == "enclosure"), {})
        url = enclosure.get("href")
    if not isinstance(url, str):
        raise ValueError("RSS item has no public HTTP enclosure")
    try:
        validate_outbound_url(url, resolve_dns=False)
    except OutboundURLRejected as exc:
        raise ValueError("RSS item has no public HTTP enclosure") from exc
    declared: int | None = None
    raw_length = enclosure.get("length")
    if raw_length not in (None, ""):
        try:
            declared = int(raw_length)
        except (TypeError, ValueError):
            declared = None
    return url, enclosure.get("type"), declared


def _episode_key(
    guid: str | None,
    enclosure_url: str,
    title: str,
    published_at: datetime,
) -> str:
    if guid:
        return normalize_guid(guid)
    payload = "\n".join(
        (
            canonical_url(enclosure_url),
            " ".join(title.split()).casefold(),
            published_at.isoformat(),
        )
    )
    return "sha256:" + hashlib.sha256(payload.encode()).hexdigest()


def _entry_hash(entry: Any) -> str:
    material = {
        "id": entry.get("id") or entry.get("guid"),
        "title": entry.get("title"),
        "published": entry.get("published") or entry.get("updated"),
        "summary": entry.get("summary") or entry.get("description"),
        "image": entry.get("image"),
        "media_thumbnail": entry.get("media_thumbnail"),
        "links": [
            {
                "href": link.get("href"),
                "rel": link.get("rel"),
                "type": link.get("type"),
                "length": link.get("length"),
            }
            for link in (entry.get("links") or [])
        ],
    }
    encoded = json.dumps(material, ensure_ascii=False, sort_keys=True).encode()
    return hashlib.sha256(encoded).hexdigest()


def _episode_image(entry: Any, feed_url: str) -> str | None:
    """Use declared item artwork only, never an arbitrary image in shownotes."""
    image = entry.get("image") or {}
    candidates = [image.get("href") or image.get("url")] if isinstance(image, dict) else []
    candidates.extend(
        item.get("url") for item in entry.get("media_thumbnail", []) if isinstance(item, dict)
    )
    for candidate in candidates:
        if not isinstance(candidate, str) or not candidate.strip():
            continue
        try:
            url = urljoin(feed_url, candidate.strip())
            parsed = urlsplit(url)
            if (
                parsed.scheme in {"http", "https"}
                and parsed.hostname
                and not parsed.username
                and not parsed.password
            ):
                return url
        except ValueError:
            continue
    return None


def channel_description(content: bytes) -> str:
    """The show description from a feed's channel header, as an import would store it.

    Unlike ``parse_rss_bytes`` this needs no valid episode, so a header read that stops
    early still yields the description.
    """
    feed = feedparser.parse(content).feed
    return str(feed.get("subtitle") or feed.get("summary") or "")


def parse_rss_bytes(
    content: bytes,
    feed_url: str,
    requested_count: int,
    apple: AppleResolution | None = None,
) -> FeedResult:
    cleaned = sanitize_rss_bytes(content)
    parsed = feedparser.parse(cleaned)
    if parsed.bozo and not parsed.entries:
        raise RSSParseError("播客订阅源格式异常，暂时无法解析节目列表。") from parsed.bozo_exception
    if not parsed.entries:
        raise RSSParseError("RSS feed contains no episodes")

    feed = parsed.feed
    title = str(feed.get("title") or (apple.title if apple else "")).strip()
    if not title:
        raise RSSParseError("RSS feed has no podcast title")
    image = feed.get("image") or {}
    image_url = image.get("href") if isinstance(image, dict) else None
    author = feed.get("author") or feed.get("itunes_author") or (apple.author if apple else None)
    podcast = PodcastRecord(
        language=str(feed.get("language") or "").strip().lower().replace("_", "-") or None,
        apple_collection_id=apple.collection_id if apple else None,
        title=title,
        author=str(author) if author else None,
        description=str(feed.get("subtitle") or feed.get("summary") or ""),
        image_url=str(image_url) if image_url else None,
        feed_url=feed_url,
        resolved_at=apple.resolved_at if apple else datetime.now(UTC),
        raw_lookup_json=apple.raw_json if apple else None,
    )

    candidates: list[EpisodeRecord] = []
    seen: set[str] = set()
    for entry in parsed.entries:
        try:
            published = parse_published(entry.get("published") or entry.get("updated"))
            enclosure_url, enclosure_type, declared_length = _enclosure(entry)
            title_value = str(entry.get("title") or "").strip()
            if not title_value:
                continue
            raw_guid = entry.get("id") or entry.get("guid")
            guid = normalize_guid(str(raw_guid)) if raw_guid else None
            key = _episode_key(guid, enclosure_url, title_value, published)
            if key in seen:
                continue
            seen.add(key)
            candidates.append(
                EpisodeRecord(
                    image_url=_episode_image(entry, feed_url),
                    guid=guid,
                    episode_key=key,
                    title=title_value,
                    published_at=published,
                    description=str(entry.get("summary") or entry.get("description") or ""),
                    duration_seconds=parse_duration(
                        entry.get("itunes_duration") or entry.get("duration")
                    ),
                    enclosure_url=enclosure_url,
                    enclosure_type=enclosure_type,
                    enclosure_declared_length=declared_length,
                    episode_url=str(entry.get("link")) if entry.get("link") else None,
                    explicit=(
                        str(entry.get("itunes_explicit"))
                        if entry.get("itunes_explicit") is not None
                        else None
                    ),
                    rss_item_hash=_entry_hash(entry),
                )
            )
        except (ValueError, TypeError):
            continue

    candidates.sort(key=lambda item: item.published_at, reverse=True)
    if not candidates:
        raise RSSParseError("No RSS items had a valid date and enclosure")
    return FeedResult(
        podcast=podcast,
        episodes=candidates[:requested_count],
        requested_count=requested_count,
        available_count=len(candidates),
    )


def _response_validator(value: str | None, *, maximum_length: int) -> str | None:
    if value is None:
        return None
    normalized = value.strip()
    if not normalized or "\r" in normalized or "\n" in normalized:
        return None
    return normalized[:maximum_length]


def _transient_fetch_error(error: BaseException) -> bool:
    # Resolution now happens before HTTPX can wrap a transient resolver failure.
    if isinstance(error, socket.gaierror):
        return error.errno == socket.EAI_AGAIN
    # Certificate failures cannot recover through immediate retries. Keep TLS
    # verification enabled and let the caller choose a verified alternate source.
    if "CERTIFICATE_VERIFY_FAILED" in str(error):
        return False
    return isinstance(error, httpx.TransportError) or (
        isinstance(error, httpx.HTTPStatusError) and error.response.status_code in {502, 503, 504}
    )


@retry(
    retry=retry_if_exception(_transient_fetch_error),
    wait=wait_exponential_jitter(initial=1, max=15),
    stop=stop_after_attempt(4),
    reraise=True,
)
def fetch_rss_conditionally(
    feed_url: str,
    requested_count: int,
    apple: AppleResolution | None = None,
    timeout_seconds: float = 60,
    *,
    etag: str | None = None,
    last_modified: str | None = None,
) -> RSSFetchResult:
    headers = {"User-Agent": "podcast-news-lab/0.1 (+personal research)"}
    safe_etag = _response_validator(etag, maximum_length=1024)
    safe_last_modified = _response_validator(last_modified, maximum_length=256)
    if safe_etag is not None:
        headers["If-None-Match"] = safe_etag
    if safe_last_modified is not None:
        headers["If-Modified-Since"] = safe_last_modified
    with open_validated_stream(
        feed_url,
        headers=headers,
        timeout=timeout_seconds,
    ) as (response, final_url):
        response_etag = _response_validator(response.headers.get("etag"), maximum_length=1024)
        response_last_modified = _response_validator(
            response.headers.get("last-modified"), maximum_length=256
        )
        if response.status_code == 304:
            return RSSFetchResult(
                feed=None,
                final_url=final_url,
                status_code=304,
                etag=response_etag or safe_etag,
                last_modified=response_last_modified or safe_last_modified,
                not_modified=True,
            )
        response.raise_for_status()
        content = response.read()
        return RSSFetchResult(
            feed=parse_rss_bytes(content, final_url, requested_count, apple),
            final_url=final_url,
            status_code=response.status_code,
            etag=response_etag,
            last_modified=response_last_modified,
            not_modified=False,
        )


def fetch_rss(
    feed_url: str,
    requested_count: int,
    apple: AppleResolution | None = None,
    timeout_seconds: float = 60,
    *,
    attempts: int | None = None,
) -> FeedResult:
    """``attempts`` lowers the transient-error retries (4 by default) for callers that
    must not wait long on one feed, such as the chart refresh."""
    fetch = (
        fetch_rss_conditionally
        if attempts is None
        else fetch_rss_conditionally.retry_with(stop=stop_after_attempt(attempts))
    )
    result = fetch(
        feed_url,
        requested_count,
        apple,
        timeout_seconds,
    )
    if result.feed is None:
        raise RSSParseError("RSS returned 304 without a cached catalog")
    return result.feed
