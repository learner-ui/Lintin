from __future__ import annotations

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.collection_store import SQLiteDiscoveryCollectionStore
from podcast_news_lab.discovery.contracts import HomeDiscovery
from podcast_news_lab.discovery.popularity_ranker import PopularityRanker
from podcast_news_lab.discovery.projections import categories
from podcast_news_lab.discovery.query_store import SQLiteDiscoveryQueryStore
from podcast_news_lab.discovery.read_cache import DiscoveryReadCache
from podcast_news_lab.discovery.site_signals_store import SiteSignalsStore
from podcast_news_lab.discovery.snapshot_store import (
    DEFAULT_STOREFRONT_MIX,
    POPULAR_EPISODE_SOURCE_MIX,
    STOREFRONT_WEIGHTS,
    PodcastRankingEntry,
    PodcastRankingFailure,
    RankedPodcastFact,
    SQLiteDiscoverySnapshotStore,
)


class SQLiteDiscoveryStore:
    """Compatibility façade over discovery persistence and read-side projections.

    New discovery code should depend on the focused snapshot, query, or collection
    store. This façade intentionally keeps the long-standing public API stable for
    sync jobs, CLI commands, and existing callers.
    """

    def __init__(self, database: Database) -> None:
        self.database = database
        self.snapshots = SQLiteDiscoverySnapshotStore(database)
        self.queries = SQLiteDiscoveryQueryStore(database)
        self.collections = SQLiteDiscoveryCollectionStore(database)
        self.site = SiteSignalsStore(database)
        self.ranker = PopularityRanker(self.snapshots, self.site)
        self._cache = DiscoveryReadCache(
            database,
            snapshots=self.snapshots,
            queries=self.queries,
            collections=self.collections,
            site=self.site,
            ranker=self.ranker,
        )

    def replace_popular_podcast_snapshot(
        self,
        *,
        provider: str,
        storefront: str,
        source_url: str,
        fetched_at: str,
        expires_at: str | None,
        entries: tuple[PodcastRankingEntry, ...],
        failures: tuple[PodcastRankingFailure, ...] = (),
    ) -> int:
        snapshot_id = self.snapshots.replace_popular_podcast_snapshot(
            provider=provider,
            storefront=storefront,
            source_url=source_url,
            fetched_at=fetched_at,
            expires_at=expires_at,
            entries=entries,
            failures=failures,
        )
        self._cache.invalidate()
        return snapshot_id

    def home(
        self,
        *,
        storefront: str | None = None,
        include_for_you: bool = True,
    ) -> HomeDiscovery:
        return self._cache.home(storefront=storefront, include_for_you=include_for_you)

    def popular_podcasts(
        self,
        *,
        limit: int,
        storefront: str | None = None,
        category: str | None = None,
    ):
        return self._cache.popular_podcasts(
            limit=limit,
            storefront=storefront,
            category=category,
        )

    def popular_episodes(
        self,
        *,
        limit: int,
        storefront: str | None = None,
        category: str | None = None,
    ):
        return self._cache.popular_episodes(
            limit=limit,
            storefront=storefront,
            category=category,
        )

    def latest_episodes(self, *, limit: int):
        return self.queries.latest_episodes(limit=limit)

    def podcast_episodes(self, *, podcast_id: int, limit: int):
        return self.queries.podcast_episodes(podcast_id=podcast_id, limit=limit)

    def replace_editorial_collection(self, **kwargs) -> None:
        self.collections.replace_editorial_collection(**kwargs)
        self._cache.invalidate()

    def editorial_collections(self, *, limit: int, episodes_per_collection: int):
        return self._cache.editorial_collections(
            limit=limit,
            episodes_per_collection=episodes_per_collection,
        )

    def editorial_collection(self, *, collection_id: str):
        collections = self._cache.editorial_collections(
            limit=1000,
            episodes_per_collection=1000,
        )
        normalized_id = collection_id.strip().lower()
        return next((item for item in collections if item.id == normalized_id), None)


# Compatibility exports for sync modules and callers that imported the old store
# module's constants/types. Implementation ownership lives in the focused modules.
_categories = categories
_RankedPodcastFact = RankedPodcastFact

__all__ = [
    "DEFAULT_STOREFRONT_MIX",
    "POPULAR_EPISODE_SOURCE_MIX",
    "STOREFRONT_WEIGHTS",
    "PodcastRankingEntry",
    "PodcastRankingFailure",
    "RankedPodcastFact",
    "SQLiteDiscoveryStore",
]
