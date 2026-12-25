from __future__ import annotations

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from time import monotonic, sleep

from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.apple import AppleChartsClient
from podcast_news_lab.discovery.podcast_index import PodcastIndexClient
from podcast_news_lab.discovery.store import (
    PodcastRankingEntry,
    PodcastRankingFailure,
    SQLiteDiscoveryStore,
)
from podcast_news_lab.feeds.apple import AppleResolution, resolve_apple_url
from podcast_news_lab.feeds.rss import fetch_rss
from podcast_news_lab.schemas import FeedResult
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore

DEFAULT_APPLE_STOREFRONTS = ("cn", "hk", "tw", "sg", "jp", "gb", "us")

# Chart refreshes only store metadata and run on a mainland server, where some feed hosts
# resolve to addresses that never answer. A short timeout and a single retry cap one dead
# feed at about half a minute; the download default (120 s x 4 attempts) held the whole
# refresh past its 30-minute limit, so no source after it ever ran (2026-10-28).
DISCOVERY_FEED_TIMEOUT_SECONDS = 15.0
DISCOVERY_FEED_ATTEMPTS = 2


def _discovery_feed_options(config: AppConfig) -> dict[str, float | int]:
    return {
        "timeout_seconds": min(config.download.timeout_seconds, DISCOVERY_FEED_TIMEOUT_SECONDS),
        "attempts": DISCOVERY_FEED_ATTEMPTS,
    }


@dataclass(frozen=True)
class DiscoverySyncFailure:
    external_id: str
    title: str
    error: str


@dataclass(frozen=True)
class DiscoverySyncOutcome:
    snapshot_id: int
    storefront: str
    source_url: str
    podcast_ids: tuple[int, ...]
    episode_count: int
    failures: tuple[DiscoverySyncFailure, ...]


@dataclass(frozen=True)
class DiscoveryRegionalSyncFailure:
    storefront: str
    error: str


@dataclass(frozen=True)
class DiscoveryRegionalSyncOutcome:
    outcomes: tuple[DiscoverySyncOutcome, ...]
    failures: tuple[DiscoveryRegionalSyncFailure, ...]


def sync_apple_discovery(
    *,
    config: AppConfig,
    database: Database,
    logger: logging.Logger,
    storefront: str,
    limit: int,
    episodes_per_podcast: int,
    charts_client: AppleChartsClient | None = None,
    resolver: Callable[[str, float], AppleResolution] = resolve_apple_url,
    feed_fetcher: Callable[..., FeedResult] = fetch_rss,
) -> DiscoverySyncOutcome:
    if not 1 <= episodes_per_podcast <= 50:
        raise ValueError("episodes_per_podcast must be between 1 and 50")
    chart = (charts_client or AppleChartsClient()).fetch_top_podcasts(
        storefront=storefront,
        limit=limit,
    )
    public_store = SQLitePublicCorpusStore(database)
    rankings: list[PodcastRankingEntry] = []
    podcast_ids: list[int] = []
    episode_count = 0
    failures: list[DiscoverySyncFailure] = []

    for position, item in enumerate(chart.podcasts, start=1):
        try:
            apple = resolver(
                item.external_id,
                min(config.download.timeout_seconds, 60),
            )
            feed = feed_fetcher(
                apple.feed_url,
                requested_count=episodes_per_podcast,
                apple=apple,
                **_discovery_feed_options(config),
            )
            if not feed.podcast.image_url and item.image_url:
                feed = feed.model_copy(
                    update={
                        "podcast": feed.podcast.model_copy(update={"image_url": item.image_url})
                    }
                )
            catalog = public_store.sync_catalog(
                feed,
                discovery_source="apple-top",
                processing_policy="metadata_only",
            )
            podcast_ids.append(catalog.podcast_id)
            episode_count += len(catalog.episode_ids)
            rankings.append(
                PodcastRankingEntry(
                    position=position,
                    podcast_id=catalog.podcast_id,
                    external_id=item.external_id,
                    categories=item.categories,
                )
            )
        except Exception as exc:  # noqa: BLE001 - isolate one unavailable public feed
            logger.warning("公共榜单播客同步失败 [%s] %s: %s", item.external_id, item.title, exc)
            failures.append(
                DiscoverySyncFailure(
                    external_id=item.external_id,
                    title=item.title,
                    error=str(exc),
                )
            )

    if not rankings:
        raise RuntimeError("Apple chart resolved no usable public podcast feeds")
    timestamp = datetime.now(UTC)
    snapshot_id = SQLiteDiscoveryStore(database).replace_popular_podcast_snapshot(
        provider="apple-marketing-tools",
        storefront=chart.storefront,
        source_url=chart.source_url,
        fetched_at=timestamp.isoformat(),
        expires_at=(timestamp + timedelta(hours=6)).isoformat(),
        entries=tuple(rankings),
        failures=tuple(
            PodcastRankingFailure(
                external_id=failure.external_id,
                title=failure.title,
                error=failure.error,
            )
            for failure in failures
        ),
    )
    return DiscoverySyncOutcome(
        snapshot_id=snapshot_id,
        storefront=chart.storefront,
        source_url=chart.source_url,
        podcast_ids=tuple(podcast_ids),
        episode_count=episode_count,
        failures=tuple(failures),
    )


def sync_apple_regions(
    *,
    config: AppConfig,
    database: Database,
    logger: logging.Logger,
    storefronts: tuple[str, ...] = DEFAULT_APPLE_STOREFRONTS,
    limit: int,
    episodes_per_podcast: int,
    charts_client: AppleChartsClient | None = None,
    resolver: Callable[[str, float], AppleResolution] = resolve_apple_url,
    feed_fetcher: Callable[..., FeedResult] = fetch_rss,
    lookup_interval_seconds: float = 3.1,
    clock: Callable[[], float] = monotonic,
    sleep_fn: Callable[[float], None] = sleep,
) -> DiscoveryRegionalSyncOutcome:
    normalized: list[str] = []
    for storefront in storefronts:
        country = storefront.strip().lower()
        if len(country) != 2 or not country.isalpha():
            raise ValueError("storefronts must contain two-letter country codes")
        if country not in normalized:
            normalized.append(country)
    if not normalized:
        raise ValueError("at least one storefront is required")

    resolution_cache: dict[str, AppleResolution] = {}
    feed_cache: dict[tuple[str, int], FeedResult] = {}
    feed_failures: dict[tuple[str, int], Exception] = {}
    last_lookup_at: float | None = None

    def cached_resolver(value: str, timeout: float) -> AppleResolution:
        nonlocal last_lookup_at
        if value not in resolution_cache:
            if lookup_interval_seconds > 0 and last_lookup_at is not None:
                remaining = lookup_interval_seconds - (clock() - last_lookup_at)
                if remaining > 0:
                    sleep_fn(remaining)
            try:
                resolution_cache[value] = resolver(value, timeout)
            finally:
                last_lookup_at = clock()
        return resolution_cache[value]

    def cached_feed_fetcher(url: str, **kwargs) -> FeedResult:
        key = (url, int(kwargs.get("requested_count") or 0))
        # A feed that failed in one storefront is not waited on again in the next one.
        if key in feed_failures:
            raise feed_failures[key]
        if key not in feed_cache:
            try:
                feed_cache[key] = feed_fetcher(url, **kwargs)
            except Exception as exc:
                feed_failures[key] = exc
                raise
        return feed_cache[key]

    outcomes: list[DiscoverySyncOutcome] = []
    failures: list[DiscoveryRegionalSyncFailure] = []
    client = charts_client or AppleChartsClient()
    for country in normalized:
        try:
            outcomes.append(
                sync_apple_discovery(
                    config=config,
                    database=database,
                    logger=logger,
                    storefront=country,
                    limit=limit,
                    episodes_per_podcast=episodes_per_podcast,
                    charts_client=client,
                    resolver=cached_resolver,
                    feed_fetcher=cached_feed_fetcher,
                )
            )
        except Exception as exc:  # noqa: BLE001 - isolate one unavailable storefront
            logger.warning("Apple 地区榜单同步失败 [%s]: %s", country, exc)
            failures.append(DiscoveryRegionalSyncFailure(storefront=country, error=str(exc)))
    if not outcomes:
        raise RuntimeError("Apple regional sync produced no usable storefront snapshots")
    return DiscoveryRegionalSyncOutcome(
        outcomes=tuple(outcomes),
        failures=tuple(failures),
    )


def sync_podcast_index_discovery(
    *,
    config: AppConfig,
    database: Database,
    logger: logging.Logger,
    scope: str,
    languages: tuple[str, ...],
    limit: int,
    episodes_per_podcast: int,
    podcast_index_client: PodcastIndexClient,
    category: str | None = None,
    feed_fetcher: Callable[..., FeedResult] = fetch_rss,
) -> DiscoverySyncOutcome:
    normalized_scope = scope.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,31}", normalized_scope):
        raise ValueError("scope must use 1-32 lowercase letters, numbers, underscores or dashes")
    if not 1 <= episodes_per_podcast <= 50:
        raise ValueError("episodes_per_podcast must be between 1 and 50")

    chart = podcast_index_client.fetch_trending(
        limit=limit,
        languages=languages,
        category=category,
    )
    public_store = SQLitePublicCorpusStore(database)
    rankings: list[PodcastRankingEntry] = []
    podcast_ids: list[int] = []
    episode_count = 0
    failures: list[DiscoverySyncFailure] = []

    for position, item in enumerate(chart.podcasts, start=1):
        try:
            feed = feed_fetcher(
                item.feed_url,
                requested_count=episodes_per_podcast,
                **_discovery_feed_options(config),
            )
            catalog = public_store.sync_catalog(
                feed,
                discovery_source="podcast-index-trending",
                processing_policy="metadata_only",
            )
            podcast_ids.append(catalog.podcast_id)
            episode_count += len(catalog.episode_ids)
            rankings.append(
                PodcastRankingEntry(
                    position=position,
                    podcast_id=catalog.podcast_id,
                    external_id=item.external_id,
                    categories=item.categories,
                    provider_score=item.trend_score,
                )
            )
        except Exception as exc:  # noqa: BLE001 - isolate one unavailable public feed
            logger.warning(
                "Podcast Index 播客同步失败 [%s] %s: %s",
                item.external_id,
                item.title,
                exc,
            )
            failures.append(
                DiscoverySyncFailure(
                    external_id=item.external_id,
                    title=item.title,
                    error=str(exc),
                )
            )

    if not rankings:
        raise RuntimeError("Podcast Index trending resolved no usable public podcast feeds")
    timestamp = datetime.now(UTC)
    snapshot_id = SQLiteDiscoveryStore(database).replace_popular_podcast_snapshot(
        provider="podcast-index",
        storefront=normalized_scope,
        source_url=chart.source_url,
        fetched_at=timestamp.isoformat(),
        expires_at=(timestamp + timedelta(hours=2)).isoformat(),
        entries=tuple(rankings),
        failures=tuple(
            PodcastRankingFailure(
                external_id=failure.external_id,
                title=failure.title,
                error=failure.error,
            )
            for failure in failures
        ),
    )
    return DiscoverySyncOutcome(
        snapshot_id=snapshot_id,
        storefront=normalized_scope,
        source_url=chart.source_url,
        podcast_ids=tuple(podcast_ids),
        episode_count=episode_count,
        failures=tuple(failures),
    )
