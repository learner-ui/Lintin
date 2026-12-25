"""Watermark-verified read cache for public, user-independent discovery assemblies."""

from __future__ import annotations

import time
from collections import OrderedDict, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from threading import RLock
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.collection_store import SQLiteDiscoveryCollectionStore
from podcast_news_lab.discovery.contracts import (
    DiscoveryCollection,
    DiscoveryEpisode,
    DiscoveryMetadata,
    DiscoveryPodcast,
    HomeDiscovery,
)
from podcast_news_lab.discovery.popularity_ranker import PopularityRanker
from podcast_news_lab.discovery.projections import episode_from_row
from podcast_news_lab.discovery.query_store import SQLiteDiscoveryQueryStore
from podcast_news_lab.discovery.site_signals_store import SiteSignalsStore
from podcast_news_lab.discovery.snapshot_store import (
    RankedPodcastFact,
    SQLiteDiscoverySnapshotStore,
)
from podcast_news_lab.sqlite_watermark import sqlite_mutation_token

DEFAULT_DISCOVERY_CACHE_MAX = 32
DEFAULT_DISCOVERY_TTL_SECONDS = 60.0


def _public_discovery_watermark(connection) -> tuple[tuple[object, ...], tuple[object, ...]]:
    """Return ``(catalog_watermark, full_discovery_watermark)`` on an open connection."""
    catalog_row = connection.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM discovery_snapshots),
            (SELECT COALESCE(MAX(id), 0) FROM discovery_snapshots),
            (SELECT COALESCE(MAX(fetched_at), '') FROM discovery_snapshots),
            (SELECT COUNT(*) FROM discovery_episode_snapshots),
            (SELECT COALESCE(MAX(id), 0) FROM discovery_episode_snapshots),
            (SELECT COALESCE(MAX(fetched_at), '') FROM discovery_episode_snapshots),
            (SELECT COUNT(*) FROM discovery_collections),
            (SELECT COALESCE(MAX(updated_at), '') FROM discovery_collections),
            (SELECT COUNT(*) FROM discovery_collection_episodes),
            (SELECT COALESCE(MAX(added_at), '') FROM discovery_collection_episodes),
            (SELECT COUNT(*) FROM podcasts),
            (SELECT COALESCE(MAX(id), 0) FROM podcasts),
            (SELECT COALESCE(MAX(resolved_at), '') FROM podcasts),
            (SELECT COUNT(*) FROM episodes),
            (SELECT COALESCE(MAX(id), 0) FROM episodes),
            (SELECT COALESCE(MAX(updated_at), '') FROM episodes),
            (SELECT COUNT(*) FROM corpus_podcast_memberships),
            (SELECT COALESCE(MAX(last_seen_at), '') FROM corpus_podcast_memberships),
            (SELECT COUNT(*) FROM corpus_episode_memberships),
            (SELECT COALESCE(MAX(last_seen_at), '') FROM corpus_episode_memberships),
            (SELECT COUNT(*) FROM episode_private_access),
            (SELECT COALESCE(SUM(episode_id), 0) FROM episode_private_access)
        """
    ).fetchone()
    signals_row = connection.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM user_podcast_state WHERE following=1),
            (SELECT COALESCE(MAX(updated_at), '') FROM user_podcast_state),
            (SELECT COUNT(*) FROM user_episode_processing_requests),
            (SELECT COALESCE(MAX(requested_at), '') FROM user_episode_processing_requests),
            (SELECT COUNT(*) FROM asr_runs WHERE status='SUCCEEDED'),
            (SELECT COUNT(*) FROM user_episode_state WHERE starred=1),
            (SELECT COALESCE(MAX(CASE WHEN starred=1 THEN updated_at END), '')
             FROM user_episode_state),
            (SELECT COUNT(*) FROM user_episode_state WHERE last_played_at IS NOT NULL),
            (SELECT COALESCE(MAX(last_played_at), '') FROM user_episode_state)
        """
    ).fetchone()
    cat = tuple(catalog_row) if catalog_row is not None else ()
    sig = tuple(signals_row) if signals_row is not None else ()
    return cat, cat + sig


@dataclass
class _HomePublicEntry:
    last_db_token: tuple[object, ...]
    cached_at: float
    full_watermark: tuple[object, ...]
    collections: tuple[DiscoveryCollection, ...]
    popular_episodes: tuple[DiscoveryEpisode, ...]
    popular_pool_120: tuple[DiscoveryEpisode, ...]
    popular_podcasts: tuple[DiscoveryPodcast, ...]
    metadata: DiscoveryMetadata
    episode_rankings: tuple[RankedPodcastFact, ...]
    context: dict[str, Any]
    follows: dict[int, set[int]]


@dataclass
class _CatalogEpisodeCache:
    last_db_token: tuple[object, ...]
    catalog_watermark: tuple[object, ...]
    by_podcast_id: dict[int, tuple[DiscoveryEpisode, ...]] = field(default_factory=dict)


@dataclass
class _GenericPublicEntry:
    last_db_token: tuple[object, ...]
    cached_at: float
    watermark: tuple[object, ...]
    value: Any


class DiscoveryReadCache:
    """Cache public discovery computations while keeping ``for_you`` and ``latest`` user-scoped."""

    def __init__(
        self,
        database: Database,
        *,
        snapshots: SQLiteDiscoverySnapshotStore,
        queries: SQLiteDiscoveryQueryStore,
        collections: SQLiteDiscoveryCollectionStore,
        site: SiteSignalsStore,
        ranker: PopularityRanker,
        ttl_seconds: float = DEFAULT_DISCOVERY_TTL_SECONDS,
        maxsize: int = DEFAULT_DISCOVERY_CACHE_MAX,
    ) -> None:
        self.database = database
        self.snapshots = snapshots
        self.queries = queries
        self.collections = collections
        self.site = site
        self.ranker = ranker
        self.ttl_seconds = ttl_seconds
        self.maxsize = max(4, maxsize)
        self._lock = RLock()
        self._home_entries: OrderedDict[tuple[object, str | None], _HomePublicEntry] = (
            OrderedDict()
        )
        self._catalog_episodes: OrderedDict[object, _CatalogEpisodeCache] = OrderedDict()
        self._generic: OrderedDict[tuple[object, ...], _GenericPublicEntry] = OrderedDict()

    def invalidate(self) -> None:
        with self._lock:
            self._home_entries.clear()
            self._catalog_episodes.clear()
            self._generic.clear()

    def _followed_public_episodes(
        self,
        podcast_ids: tuple[int, ...],
        *,
        db_token: tuple[object, ...] | None,
        catalog_watermark: tuple[object, ...] | None,
    ) -> Iterable[DiscoveryEpisode]:
        if not podcast_ids:
            return ()
        unique_ids = tuple(dict.fromkeys(podcast_ids))
        if db_token is None:
            return tuple(
                episode_from_row(row)
                for row in self.queries.public_episode_rows(
                    snapshot_id=None, podcast_ids=unique_ids
                )
            )
        db_key = db_token[0]
        missing = unique_ids
        with self._lock:
            state = self._catalog_episodes.get(db_key)
            if state is not None and (
                state.last_db_token == db_token
                or (catalog_watermark is not None and state.catalog_watermark == catalog_watermark)
            ):
                state.last_db_token = db_token
                self._catalog_episodes.move_to_end(db_key)
                missing = tuple(pid for pid in unique_ids if pid not in state.by_podcast_id)
                if not missing:
                    return tuple(
                        ep for pid in unique_ids for ep in state.by_podcast_id.get(pid, ())
                    )

        if catalog_watermark is None:
            with self.database.connect() as connection:
                catalog_watermark, _ = _public_discovery_watermark(connection)

        rows = self.queries.public_episode_rows(snapshot_id=None, podcast_ids=missing)
        grouped: dict[int, list[DiscoveryEpisode]] = defaultdict(list)
        for row in rows:
            grouped[int(row["podcast_id"])].append(episode_from_row(row))
        loaded = {pid: tuple(grouped.get(pid, ())) for pid in missing}

        with self._lock:
            state = self._catalog_episodes.get(db_key)
            if state is None or state.catalog_watermark != catalog_watermark:
                state = _CatalogEpisodeCache(
                    last_db_token=db_token,
                    catalog_watermark=catalog_watermark,
                )
                self._catalog_episodes[db_key] = state
                while len(self._catalog_episodes) > 8:
                    self._catalog_episodes.popitem(last=False)
            state.last_db_token = db_token
            state.by_podcast_id.update(loaded)
            self._catalog_episodes.move_to_end(db_key)
            return tuple(ep for pid in unique_ids for ep in state.by_podcast_id.get(pid, ()))

    def home(
        self,
        *,
        storefront: str | None = None,
        include_for_you: bool = True,
    ) -> HomeDiscovery:
        normalized_storefront = storefront.lower() if storefront else None
        with self.database.read_session() as connection:
            db_token = sqlite_mutation_token(self.database)
            now_mono = time.monotonic()
            entry: _HomePublicEntry | None = None
            catalog_wm: tuple[object, ...] | None = None
            full_wm: tuple[object, ...] | None = None

            if db_token is not None:
                key = (db_token[0], normalized_storefront)
                with self._lock:
                    candidate = self._home_entries.get(key)
                    if (
                        candidate is not None
                        and (now_mono - candidate.cached_at) <= self.ttl_seconds
                        and candidate.last_db_token == db_token
                    ):
                        self._home_entries.move_to_end(key)
                        entry = candidate
                if entry is None and candidate is not None and (
                    (now_mono - candidate.cached_at) <= self.ttl_seconds
                ):
                    catalog_wm, full_wm = _public_discovery_watermark(connection)
                    with self._lock:
                        candidate = self._home_entries.get(key)
                        if candidate is not None and candidate.full_watermark == full_wm:
                            candidate.last_db_token = db_token
                            self._home_entries.move_to_end(key)
                            entry = candidate

            if entry is None:
                if db_token is not None and full_wm is None:
                    catalog_wm, full_wm = _public_discovery_watermark(connection)
                snapshots = self.snapshots.current_snapshots(normalized_storefront)
                ranked, context = self.ranker.rank(snapshots)
                podcast_rankings = ranked[:30]
                episode_rankings = ranked[:100]
                episode_rows = (
                    self.queries.public_episode_rows(
                        snapshot_id=None,
                        podcast_ids=tuple(item.podcast_id for item in episode_rankings),
                    )
                    if episode_rankings
                    else ()
                )
                popular_pool_120 = self.queries.popular_episodes(
                    rankings=episode_rankings,
                    limit=120,
                    episode_rows=episode_rows,
                    **context,
                )
                # Note: source-queue interleaving at limit=24 vs limit=120 uses the same prefix
                # when per-show caps are monotonic, yet computing limit=24 from the already-fetched
                # episode_rows preserves exact parity when a source queue is shorter than 120.
                popular_episodes_24 = self.queries.popular_episodes(
                    rankings=episode_rankings,
                    limit=24,
                    episode_rows=episode_rows,
                    **context,
                )
                collections = self.collections.editorial_collections(
                    limit=10,
                    episodes_per_collection=4,
                )
                popular_podcasts = self.queries.popular_podcasts(rankings=podcast_rankings)
                metadata = self.queries.metadata(snapshots)
                follows = self.site.follows_by_user()

                entry = _HomePublicEntry(
                    last_db_token=db_token or (),
                    cached_at=now_mono,
                    full_watermark=full_wm or (),
                    collections=collections,
                    popular_episodes=popular_episodes_24,
                    popular_pool_120=popular_pool_120,
                    popular_podcasts=popular_podcasts,
                    metadata=metadata,
                    episode_rankings=episode_rankings,
                    context=context,
                    follows=follows,
                )
                if db_token is not None:
                    key = (db_token[0], normalized_storefront)
                    with self._lock:
                        self._home_entries[key] = entry
                        self._home_entries.move_to_end(key)
                        while len(self._home_entries) > self.maxsize:
                            self._home_entries.popitem(last=False)

            for_you = (
                self.queries.for_you(
                    entry.episode_rankings,
                    limit=18,
                    follows=entry.follows,
                    popular_pool=entry.popular_pool_120,
                    followed_episodes_loader=lambda pids: self._followed_public_episodes(
                        pids,
                        db_token=db_token,
                        catalog_watermark=catalog_wm,
                    ),
                    **entry.context,
                )
                if include_for_you
                else ()
            )
            latest = self.queries.latest_episodes(limit=24)
            return HomeDiscovery(
                collections=entry.collections,
                for_you=for_you,
                popular_episodes=entry.popular_episodes,
                popular_podcasts=entry.popular_podcasts,
                latest=latest,
                metadata=entry.metadata,
            )

    def _cached_public_query(
        self,
        cache_key_suffix: tuple[object, ...],
        compute,
        *,
        catalog_only: bool = False,
    ):
        db_token = sqlite_mutation_token(self.database)
        if db_token is None:
            return compute()
        now_mono = time.monotonic()
        full_key = (db_token[0], *cache_key_suffix)
        with self._lock:
            entry = self._generic.get(full_key)
            if (
                entry is not None
                and (now_mono - entry.cached_at) <= self.ttl_seconds
                and entry.last_db_token == db_token
            ):
                self._generic.move_to_end(full_key)
                return entry.value

        with self.database.read_session() as connection:
            cat_wm, full_wm = _public_discovery_watermark(connection)
            target_wm = cat_wm if catalog_only else full_wm
            with self._lock:
                entry = self._generic.get(full_key)
                if (
                    entry is not None
                    and (now_mono - entry.cached_at) <= self.ttl_seconds
                    and entry.watermark == target_wm
                ):
                    entry.last_db_token = db_token
                    self._generic.move_to_end(full_key)
                    return entry.value
            value = compute()
            db_token_after = sqlite_mutation_token(self.database) or db_token
            with self._lock:
                self._generic[full_key] = _GenericPublicEntry(
                    last_db_token=db_token_after,
                    cached_at=now_mono,
                    watermark=target_wm,
                    value=value,
                )
                self._generic.move_to_end(full_key)
                while len(self._generic) > self.maxsize:
                    self._generic.popitem(last=False)
            return value

    def popular_podcasts(
        self,
        *,
        limit: int,
        storefront: str | None = None,
        category: str | None = None,
    ) -> tuple[DiscoveryPodcast, ...]:
        norm_sf = storefront.lower() if storefront else None
        norm_cat = category.casefold() if category else None

        def _compute() -> tuple[DiscoveryPodcast, ...]:
            with self.database.read_session():
                snapshots = self.snapshots.current_snapshots(norm_sf)
                ranked, _ = self.ranker.rank(snapshots, category=category)
                return self.queries.popular_podcasts(rankings=ranked[:limit])

        return self._cached_public_query(
            ("popular_podcasts", limit, norm_sf, norm_cat),
            _compute,
        )

    def popular_episodes(
        self,
        *,
        limit: int,
        storefront: str | None = None,
        category: str | None = None,
    ) -> tuple[DiscoveryEpisode, ...]:
        norm_sf = storefront.lower() if storefront else None
        norm_cat = category.casefold() if category else None

        def _compute() -> tuple[DiscoveryEpisode, ...]:
            with self.database.read_session():
                snapshots = self.snapshots.current_snapshots(norm_sf)
                ranked, context = self.ranker.rank(snapshots, category=category)
                return self.queries.popular_episodes(
                    rankings=ranked[: max(limit * 2, 100)],
                    limit=limit,
                    category=category,
                    **context,
                )

        return self._cached_public_query(
            ("popular_episodes", limit, norm_sf, norm_cat),
            _compute,
        )

    def editorial_collections(
        self,
        *,
        limit: int,
        episodes_per_collection: int,
    ) -> tuple[DiscoveryCollection, ...]:
        return self._cached_public_query(
            ("editorial_collections", limit, episodes_per_collection),
            lambda: self.collections.editorial_collections(
                limit=limit,
                episodes_per_collection=episodes_per_collection,
            ),
            catalog_only=True,
        )
