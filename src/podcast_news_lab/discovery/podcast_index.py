from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha1
from time import time
from urllib.parse import urlsplit

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential_jitter

# Podcast Index OpenAPI 1.12.1 documents the base URL, auth headers and
# /podcasts/trending response contract used below.
# Source: https://podcastindex-org.github.io/docs-api/pi_api.json
PODCAST_INDEX_BASE_URL = "https://api.podcastindex.org/api/1.0"


@dataclass(frozen=True)
class PodcastIndexPodcast:
    external_id: str
    title: str
    author: str | None
    image_url: str | None
    feed_url: str
    language: str | None
    categories: tuple[str, ...]
    trend_score: float | None


@dataclass(frozen=True)
class PodcastIndexChart:
    scope: str
    source_url: str
    podcasts: tuple[PodcastIndexPodcast, ...]


class PodcastIndexError(RuntimeError):
    """Podcast Index returned an unusable response."""


class PodcastIndexClient:
    def __init__(
        self,
        *,
        api_key: str,
        api_secret: str,
        timeout_seconds: float = 20,
        clock=time,
    ) -> None:
        self.api_key = api_key.strip()
        self.api_secret = api_secret.strip()
        if not self.api_key or not self.api_secret:
            raise ValueError("Podcast Index API key and secret are required")
        self.timeout_seconds = timeout_seconds
        self.clock = clock

    def _headers(self) -> dict[str, str]:
        auth_date = str(int(self.clock()))
        digest = sha1(  # noqa: S324 - protocol-mandated request signature, not password hashing
            f"{self.api_key}{self.api_secret}{auth_date}".encode(),
            usedforsecurity=False,
        ).hexdigest()
        return {
            "User-Agent": "podcast-news-lab/0.1",
            "X-Auth-Key": self.api_key,
            "X-Auth-Date": auth_date,
            "Authorization": digest,
        }

    @retry(
        retry=retry_if_exception_type((httpx.TransportError, httpx.TimeoutException)),
        wait=wait_exponential_jitter(initial=1, max=10),
        stop=stop_after_attempt(4),
        reraise=True,
    )
    def fetch_trending(
        self,
        *,
        limit: int,
        languages: tuple[str, ...] = (),
        category: str | None = None,
    ) -> PodcastIndexChart:
        if not 1 <= limit <= 1000:
            raise ValueError("limit must be between 1 and 1000")
        normalized_languages = tuple(
            dict.fromkeys(value.strip().lower() for value in languages if value.strip())
        )
        normalized_category = category.strip() if category else None
        params: dict[str, str | int] = {"max": limit}
        if normalized_languages:
            params["lang"] = ",".join(normalized_languages)
        if normalized_category:
            params["cat"] = normalized_category
        endpoint = f"{PODCAST_INDEX_BASE_URL}/podcasts/trending"
        with httpx.Client(
            follow_redirects=True,
            timeout=self.timeout_seconds,
            headers=self._headers(),
        ) as client:
            response = client.get(endpoint, params=params)
            response.raise_for_status()
        scope = ",".join(normalized_languages) if normalized_languages else "global"
        return parse_trending(response.json(), scope=scope, source_url=str(response.url))


def parse_trending(payload: object, *, scope: str, source_url: str) -> PodcastIndexChart:
    if not isinstance(payload, dict) or not isinstance(payload.get("feeds"), list):
        raise PodcastIndexError("Podcast Index response has no feeds array")
    if payload.get("status") is False:
        raise PodcastIndexError(str(payload.get("description") or "Podcast Index request failed"))

    podcasts: list[PodcastIndexPodcast] = []
    for item in payload["feeds"]:
        if not isinstance(item, dict):
            continue
        external_id = str(item.get("id") or "").strip()
        title = str(item.get("title") or "").strip()
        feed_url = str(item.get("url") or "").strip()
        parsed_feed_url = urlsplit(feed_url)
        if (
            not external_id.isdigit()
            or not title
            or parsed_feed_url.scheme not in {"http", "https"}
        ):
            continue
        category_data = item.get("categories")
        if isinstance(category_data, dict):
            categories = tuple(
                dict.fromkeys(
                    str(value).strip() for value in category_data.values() if str(value).strip()
                )
            )
        elif isinstance(category_data, list):
            categories = tuple(
                dict.fromkeys(str(value).strip() for value in category_data if str(value).strip())
            )
        else:
            categories = ()
        image_url = str(item.get("artwork") or item.get("image") or "").strip() or None
        score = item.get("trendScore")
        try:
            trend_score = float(score) if score is not None else None
        except (TypeError, ValueError):
            trend_score = None
        podcasts.append(
            PodcastIndexPodcast(
                external_id=external_id,
                title=title,
                author=str(item.get("author") or "").strip() or None,
                image_url=image_url,
                feed_url=feed_url,
                language=str(item.get("language") or "").strip().lower() or None,
                categories=categories,
                trend_score=trend_score,
            )
        )
    if not podcasts:
        raise PodcastIndexError("Podcast Index response contains no usable podcast feeds")
    return PodcastIndexChart(
        scope=scope,
        source_url=source_url,
        podcasts=tuple(podcasts),
    )
