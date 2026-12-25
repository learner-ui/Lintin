"""Read-only, bounded RSS metadata preview for an explicitly chosen import."""

from __future__ import annotations

import ipaddress
import re
import socket
import time
from collections.abc import Callable
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

from podcast_news_lab.feeds.rss import parse_rss_bytes


def validate_preview_url(url: str) -> None:
    parsed = urlsplit(url)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.port not in {None, 80, 443}
    ):
        raise ValueError("Use a public HTTP RSS URL without credentials")
    addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 443, type=socket.SOCK_STREAM)

    def allowed(address: str) -> bool:
        resolved = ipaddress.ip_address(address)
        mapped = (
            ipaddress.IPv4Address(int(resolved) & 0xFFFFFFFF)
            if resolved.version == 6 and resolved in ipaddress.ip_network("::ffff:0:0:0/96")
            else resolved
        )
        if mapped.is_global:
            return True
        # macOS TUN proxies resolve public hostnames into the RFC 2544 fake-IP
        # range (including their IPv6 mapping). Keep TLS hostname verification;
        # never admit literal/private addresses or plain HTTP via this exception.
        try:
            ipaddress.ip_address(parsed.hostname)
            return False
        except ValueError:
            pass
        return parsed.scheme == "https" and mapped in ipaddress.ip_network("198.18.0.0/15")

    if not addresses or not all(allowed(item[4][0]) for item in addresses):
        raise ValueError("RSS preview requires a public network address")


def fetch_preview_bytes(
    url: str, *, timeout: float = 10, deadline_seconds: float = 20
) -> tuple[bytes, str]:
    deadline = time.monotonic() + deadline_seconds
    with httpx.Client(timeout=timeout, follow_redirects=False, trust_env=False) as client:
        for _ in range(6):
            validate_preview_url(url)
            with client.stream(
                "GET", url, headers={"User-Agent": "podcast-news-lab/0.1"}
            ) as response:
                if response.is_redirect:
                    url = urljoin(url, response.headers.get("location", ""))
                    continue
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
                return bytes(data), url
    raise ValueError("RSS feed redirects too many times")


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
