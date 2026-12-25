from __future__ import annotations

from dataclasses import dataclass

import httpx
from tenacity import retry, retry_if_exception_type, stop_after_attempt, wait_exponential_jitter

# Apple publishes these country/storefront chart URLs through its official RSS Builder.
# Source: https://rss.marketingtools.apple.com/
APPLE_MARKETING_TOOLS_BASE = "https://rss.marketingtools.apple.com/api/v2"


@dataclass(frozen=True)
class AppleChartPodcast:
    external_id: str
    title: str
    author: str | None
    image_url: str | None
    external_url: str | None
    categories: tuple[str, ...]


@dataclass(frozen=True)
class ApplePodcastChart:
    storefront: str
    source_url: str
    updated_at: str | None
    podcasts: tuple[AppleChartPodcast, ...]


class AppleChartsError(RuntimeError):
    """Apple Marketing Tools returned an unusable podcast chart."""


class AppleChartsClient:
    def __init__(self, *, timeout_seconds: float = 20) -> None:
        self.timeout_seconds = timeout_seconds

    @retry(
        retry=retry_if_exception_type((httpx.TransportError, httpx.TimeoutException)),
        wait=wait_exponential_jitter(initial=1, max=10),
        stop=stop_after_attempt(4),
        reraise=True,
    )
    def fetch_top_podcasts(self, *, storefront: str, limit: int) -> ApplePodcastChart:
        country = storefront.strip().lower()
        if len(country) != 2 or not country.isalpha():
            raise ValueError("storefront must be a two-letter country code")
        if not 1 <= limit <= 100:
            raise ValueError("limit must be between 1 and 100")
        source_url = (
            f"{APPLE_MARKETING_TOOLS_BASE}/{country}/podcasts/top/{limit}/podcasts.json"
        )
        with httpx.Client(
            follow_redirects=True,
            timeout=self.timeout_seconds,
            headers={"User-Agent": "podcast-news-lab/0.1"},
        ) as client:
            response = client.get(source_url)
            response.raise_for_status()
        return parse_chart(response.json(), storefront=country, source_url=source_url)


def parse_chart(payload: object, *, storefront: str, source_url: str) -> ApplePodcastChart:
    if not isinstance(payload, dict) or not isinstance(payload.get("feed"), dict):
        raise AppleChartsError("Apple podcast chart has no feed object")
    feed = payload["feed"]
    results = feed.get("results")
    if not isinstance(results, list):
        raise AppleChartsError("Apple podcast chart has no results array")
    podcasts: list[AppleChartPodcast] = []
    for item in results:
        if not isinstance(item, dict) or item.get("kind") != "podcasts":
            continue
        external_id = str(item.get("id") or "").strip()
        title = str(item.get("name") or "").strip()
        if not external_id.isdigit() or not title:
            continue
        categories = tuple(
            str(genre.get("name")).strip()
            for genre in item.get("genres", [])
            if isinstance(genre, dict) and str(genre.get("name") or "").strip()
        )
        podcasts.append(
            AppleChartPodcast(
                external_id=external_id,
                title=title,
                author=(
                    str(item["artistName"]).strip() if item.get("artistName") else None
                ),
                image_url=(
                    str(item["artworkUrl100"]).strip()
                    if item.get("artworkUrl100")
                    else None
                ),
                external_url=str(item["url"]).strip() if item.get("url") else None,
                categories=categories,
            )
        )
    if not podcasts:
        raise AppleChartsError("Apple podcast chart contains no usable podcasts")
    return ApplePodcastChart(
        storefront=storefront,
        source_url=source_url,
        updated_at=str(feed["updated"]) if feed.get("updated") else None,
        podcasts=tuple(podcasts),
    )
