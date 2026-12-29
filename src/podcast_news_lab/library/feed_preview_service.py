"""Read-only, bounded RSS metadata preview for an explicitly chosen import."""

from __future__ import annotations

import re
import time
from collections.abc import Callable
from typing import Any

import httpx

from podcast_news_lab.feeds.rss import parse_rss_bytes
from podcast_news_lab.network import (
    ValidatedOutboundURL,
    open_validated_stream,
    validate_outbound_url,
)


def validate_preview_url(url: str) -> ValidatedOutboundURL:
    return validate_outbound_url(url)


def fetch_preview_bytes(
    url: str, *, timeout: float = 10, deadline_seconds: float = 20
) -> tuple[bytes, str]:
    deadline = time.monotonic() + deadline_seconds
    with open_validated_stream(
        url,
        headers={"User-Agent": "podcast-news-lab/0.1"},
        timeout=timeout,
        max_redirects=5,
        validator=validate_preview_url,
        client_factory=httpx.Client,
    ) as (response, final_url):
        response.raise_for_status()
        data = bytearray()
        for chunk in response.iter_bytes():
            data.extend(chunk)
            if len(data) > 16_000_000:
                raise ValueError("RSS feed exceeds the 16 MB preview limit")
            if time.monotonic() > deadline:
                raise ValueError("RSS preview timed out")
            # Feedparser accepts an incomplete document once an entry is
            # complete. Preview only needs channel metadata and one item;
            # do not download years of archives just to render its title.
            # Cut right after that entry: a chunk can end inside a multi-byte
            # character, and feedparser then decodes the feed as a Western
            # encoding (Chinese text turns into "ć‹ż...").
            item_end = re.search(rb"</(?:[\w-]+:)?(?:item|entry)\s*>", data, re.I)
            if item_end:
                del data[item_end.end() :]
                break
        return bytes(data), final_url


class FeedPreviewService:
    def __init__(self, fetch: Callable[[str], tuple[bytes, str]] = fetch_preview_bytes) -> None:
        self.fetch = fetch

    def preview(self, url: str) -> dict[str, Any]:
        try:
            content, final_url = self.fetch(url)
            feed = parse_rss_bytes(content, final_url, requested_count=1)
            return {"title": feed.podcast.title, "image_url": feed.podcast.image_url, "url": url}
        except (ValueError, RuntimeError, httpx.HTTPError, OSError) as exc:
            # Never include a upstream URL/query in errors (private feeds may contain tokens).
            raise ValueError(
                "Unable to validate this RSS feed. Check its URL and try again."
            ) from exc
