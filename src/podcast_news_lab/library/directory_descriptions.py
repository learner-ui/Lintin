"""Descriptions for podcast search results that exist only in Apple's directory.

Apple's Search API returns no description for a podcast, so a show that is not in the local
catalog would render as an empty card. Its own RSS channel header carries the description:
it is read through the SSRF-guarded preview fetch (which stops after the first item), cached
in memory, and filled in within a short budget. Fetches still running when the budget ends
keep filling the cache, so the next search shows them.
"""

from __future__ import annotations

import logging
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Iterable
from concurrent.futures import Future, ThreadPoolExecutor, wait

import httpx

from podcast_news_lab.feeds.rss import channel_description
from podcast_news_lab.library.feed_preview_service import fetch_preview_bytes
from podcast_news_lab.presentation.episode_text import plain_text

logger = logging.getLogger(__name__)

DESCRIPTION_LIMIT = 640


def _fetch(url: str) -> tuple[bytes, str]:
    # Ximalaya, Lizhi and other hosts list http:// feeds but serve the same feed over https.
    # Prefer https: a proxy that resolves names into its fake-IP range is trusted only with
    # TLS hostname verification (see validate_preview_url).
    if url.startswith("http://"):
        try:
            return fetch_preview_bytes("https://" + url[7:], timeout=4, deadline_seconds=6)
        except (ValueError, httpx.HTTPError, OSError):
            pass
    return fetch_preview_bytes(url, timeout=4, deadline_seconds=6)


class DirectoryDescriptions:
    def __init__(
        self,
        fetch: Callable[[str], tuple[bytes, str]] = _fetch,
        *,
        budget_seconds: float = 2.5,
        workers: int = 8,
        ttl_seconds: float = 24 * 3600,
        failure_ttl_seconds: float = 10 * 60,
        max_entries: int = 4000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.fetch = fetch
        self.budget_seconds = budget_seconds
        self.ttl_seconds = ttl_seconds
        self.failure_ttl_seconds = failure_ttl_seconds
        self.max_entries = max_entries
        self.clock = clock
        self._executor = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="feed-desc")
        # Re-entrant: a fetch that already finished runs its done-callback under this lock.
        self._lock = threading.RLock()
        self._cache: OrderedDict[str, tuple[float, str | None]] = OrderedDict()
        self._pending: dict[str, Future[str | None]] = {}

    def _load(self, url: str) -> str | None:
        try:
            content, _final_url = self.fetch(url)
            description = channel_description(content)
        except (ValueError, RuntimeError, httpx.HTTPError, OSError) as exc:
            # Best effort: the card keeps an empty description. Never log the feed URL,
            # which can carry a private token.
            logger.info("directory podcast description unavailable: %s", type(exc).__name__)
            return None
        text = plain_text(description)
        return text[:DESCRIPTION_LIMIT] or None

    def _store(self, url: str, future: Future[str | None]) -> None:
        value = None if future.cancelled() or future.exception() else future.result()
        ttl = self.ttl_seconds if value else self.failure_ttl_seconds
        with self._lock:
            self._pending.pop(url, None)
            self._cache[url] = (self.clock() + ttl, value)
            self._cache.move_to_end(url)
            while len(self._cache) > self.max_entries:
                self._cache.popitem(last=False)

    def _cached(self, url: str) -> tuple[bool, str | None]:
        entry = self._cache.get(url)
        if entry is None or entry[0] <= self.clock():
            return False, None
        return True, entry[1]

    def describe(self, feed_urls: Iterable[str]) -> dict[str, str]:
        """Return the descriptions known within the budget, keyed by feed URL."""
        found: dict[str, str] = {}
        waiting: dict[str, Future[str | None]] = {}
        with self._lock:
            for url in dict.fromkeys(feed_urls):
                hit, value = self._cached(url)
                if hit:
                    if value:
                        found[url] = value
                    continue
                future = self._pending.get(url)
                if future is None:
                    future = self._executor.submit(self._load, url)
                    self._pending[url] = future
                    future.add_done_callback(lambda done, url=url: self._store(url, done))
                waiting[url] = future
        if waiting:
            wait(waiting.values(), timeout=self.budget_seconds)
        for url, future in waiting.items():
            if future.done() and not future.cancelled() and not future.exception():
                value = future.result()
                if value:
                    found[url] = value
        return found
