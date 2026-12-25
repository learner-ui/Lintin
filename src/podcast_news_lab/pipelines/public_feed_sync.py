from __future__ import annotations

import os
import socket
from collections.abc import Callable
from dataclasses import dataclass

import httpx

from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.feeds.apple import AppleResolution, is_apple_url
from podcast_news_lab.feeds.rss import RSSFetchResult, fetch_rss_conditionally
from podcast_news_lab.pipelines.corpus import resolve_source
from podcast_news_lab.search.public_corpus_store import (
    PublicCatalogSync,
    SQLitePublicCorpusStore,
)
from podcast_news_lab.search.public_feed_store import (
    PublicFeedSource,
    SQLitePublicFeedStore,
)

FeedResolver = Callable[[str, AppConfig], tuple[str, AppleResolution | None]]
FeedFetcher = Callable[..., RSSFetchResult]


@dataclass(frozen=True)
class PublicFeedSyncPolicy:
    refresh_interval_seconds: int = 6 * 60 * 60
    retry_delay_seconds: int = 60
    maximum_retry_delay_seconds: int = 6 * 60 * 60
    lease_seconds: int = 5 * 60


@dataclass(frozen=True)
class PublicFeedSyncOutcome:
    source: PublicFeedSource
    result: str
    catalog: PublicCatalogSync | None = None
    error: str | None = None


class PublicFeedSyncService:
    """Explicit, metadata-only public-feed synchronization and scheduling."""

    def __init__(
        self,
        database: Database,
        config: AppConfig,
        *,
        resolver: FeedResolver = resolve_source,
        fetcher: FeedFetcher = fetch_rss_conditionally,
        policy: PublicFeedSyncPolicy | None = None,
    ) -> None:
        self.store = SQLitePublicFeedStore(database)
        self.catalog_store = SQLitePublicCorpusStore(database)
        self.config = config
        self.resolver = resolver
        self.fetcher = fetcher
        self.policy = policy or PublicFeedSyncPolicy()

    def register(self, source_url: str) -> PublicFeedSource:
        normalized = source_url.strip()
        if not normalized:
            raise ValueError("feed source URL is required")
        if not is_apple_url(normalized) and not normalized.startswith(("http://", "https://")):
            raise ValueError("Only Apple Podcasts and public HTTP(S) RSS URLs are supported")
        return self.store.register(normalized)

    def sync(
        self,
        source_id: int,
        *,
        metadata_limit: int,
        force: bool = False,
        lease_owner: str | None = None,
        processing_policy: str = "metadata_only",
    ) -> PublicFeedSyncOutcome:
        if metadata_limit < 1:
            raise ValueError("metadata_limit must be positive")
        worker = lease_owner or f"{socket.gethostname()}:{os.getpid()}"
        claimed = self.store.claim(
            source_id,
            lease_owner=worker,
            lease_seconds=self.policy.lease_seconds,
            force=force,
        )
        if claimed is None:
            source = self.store.get(source_id)
            if source is None:
                raise ValueError(f"public feed source not found: {source_id}")
            return PublicFeedSyncOutcome(source=source, result="NOT_DUE")

        try:
            feed_url, apple = self.resolver(claimed.source_url, self.config)
            fetched = self.fetcher(
                feed_url,
                requested_count=metadata_limit,
                apple=apple,
                timeout_seconds=self.config.download.timeout_seconds,
                etag=claimed.etag,
                last_modified=claimed.last_modified,
            )
            if fetched.not_modified:
                if claimed.podcast_id is None:
                    raise RuntimeError("RSS returned 304 before a catalog was stored")
                source = self.store.complete(
                    claimed.id,
                    resolved_feed_url=fetched.final_url,
                    podcast_id=claimed.podcast_id,
                    refresh_interval_seconds=self.policy.refresh_interval_seconds,
                    etag=fetched.etag or claimed.etag,
                    last_modified=fetched.last_modified or claimed.last_modified,
                    http_status=fetched.status_code,
                    not_modified=True,
                )
                catalog = self.catalog_store.latest_catalog(
                    claimed.podcast_id, episode_limit=metadata_limit
                )
                if catalog is None:
                    raise RuntimeError("RSS returned 304 without a stored catalog snapshot")
                self.catalog_store.set_episode_processing_policy(
                    catalog.episode_ids,
                    processing_policy=processing_policy,
                )
                return PublicFeedSyncOutcome(
                    source=source,
                    result="NOT_MODIFIED",
                    catalog=catalog,
                )
            if fetched.feed is None:
                raise RuntimeError("RSS fetch returned no catalog")
            catalog = self.catalog_store.sync_catalog(
                fetched.feed,
                processing_policy=processing_policy,
            )
            source = self.store.complete(
                claimed.id,
                resolved_feed_url=fetched.final_url,
                podcast_id=catalog.podcast_id,
                refresh_interval_seconds=self.policy.refresh_interval_seconds,
                etag=fetched.etag,
                last_modified=fetched.last_modified,
                http_status=fetched.status_code,
                not_modified=False,
            )
            assert source is not None
            return PublicFeedSyncOutcome(
                source=source,
                result="UPDATED",
                catalog=catalog,
            )
        except Exception as exc:  # noqa: BLE001 - every source failure is persisted
            http_status = (
                exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
            )
            retry_delay = min(
                self.policy.maximum_retry_delay_seconds,
                self.policy.retry_delay_seconds
                * (2 ** min(claimed.consecutive_failures, 8)),
            )
            source = self.store.fail(
                claimed.id,
                str(exc),
                retry_delay_seconds=retry_delay,
                http_status=http_status,
            )
            return PublicFeedSyncOutcome(
                source=source,
                result="FAILED",
                error=str(exc),
            )

    def sync_due(
        self,
        *,
        metadata_limit: int,
        source_limit: int,
        lease_owner: str | None = None,
    ) -> tuple[PublicFeedSyncOutcome, ...]:
        source_ids = self.store.due_source_ids(limit=source_limit)
        return tuple(
            self.sync(
                source_id,
                metadata_limit=metadata_limit,
                lease_owner=lease_owner,
            )
            for source_id in source_ids
        )
