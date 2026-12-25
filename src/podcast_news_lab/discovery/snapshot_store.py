from __future__ import annotations

import json
from collections import defaultdict, deque
from dataclasses import dataclass

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.projections import categories

DEFAULT_STOREFRONT_MIX = (
    ("cn", 4),
    # Xiaoyuzhou via xyzrank (ADR 0002): play-count based, weighted like the cn chart.
    ("xyz", 4),
    ("hk", 2),
    ("tw", 2),
    ("zh", 3),
    ("sg", 1),
    ("jp", 1),
    ("gb", 1),
    ("global", 2),
    ("us", 2),
)
STOREFRONT_WEIGHTS = dict(DEFAULT_STOREFRONT_MIX)
POPULAR_EPISODE_SOURCE_MIX = (("podcast", 2), ("xiaoyuzhou", 2), ("youtube", 1))


@dataclass(frozen=True)
class PodcastRankingEntry:
    position: int
    podcast_id: int
    external_id: str
    categories: tuple[str, ...]
    provider_score: float | None = None


@dataclass(frozen=True)
class PodcastRankingFailure:
    external_id: str
    title: str
    error: str


@dataclass(frozen=True)
class RankedPodcastFact:
    podcast_id: int
    provider: str
    storefront: str
    source_position: int
    categories: tuple[str, ...]
    provider_score: float | None


class SQLiteDiscoverySnapshotStore:
    """Persist and rank auditable public discovery snapshots."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def record_popular_episode_snapshot(
        self,
        *,
        provider: str,
        scope: str,
        source_url: str,
        query_json: str,
        fetched_at: str,
        expires_at: str,
        rankings: tuple[tuple[int, int, str, float | None], ...],
        source_query: str,
        failures: tuple[str, ...] = (),
    ) -> int:
        """Episode-level chart: (position, episode_id, external_id, provider_score) rows."""
        with self.database.transaction() as connection:
            snapshot_id = int(
                connection.execute(
                    """
                    INSERT INTO discovery_episode_snapshots(
                        provider, scope, kind, source_url, query_json, status,
                        fetched_at, expires_at, item_count, failure_count, error_message
                    ) VALUES (?, ?, 'POPULAR_EPISODES', ?, ?, 'SUCCEEDED', ?, ?, ?, ?, ?)
                    """,
                    (
                        provider,
                        scope,
                        source_url,
                        query_json,
                        fetched_at,
                        expires_at,
                        len(rankings),
                        len(failures),
                        "; ".join(failures)[:2000] or None,
                    ),
                ).lastrowid
            )
            connection.executemany(
                """
                INSERT INTO discovery_episode_rankings(
                    snapshot_id, position, episode_id, external_id,
                    source_query, source_position, provider_score
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (snapshot_id, position, episode_id, external_id, source_query, position, score)
                    for position, episode_id, external_id, score in rankings
                ],
            )
        return snapshot_id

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
        with self.database.transaction() as connection:
            cursor = connection.execute(
                """
                INSERT INTO discovery_snapshots(
                    provider, storefront, kind, source_url, status,
                    fetched_at, expires_at, item_count, failure_count
                ) VALUES (?, ?, 'POPULAR_PODCASTS', ?, 'SUCCEEDED', ?, ?, ?, ?)
                """,
                (
                    provider,
                    storefront,
                    source_url,
                    fetched_at,
                    expires_at,
                    len(entries),
                    len(failures),
                ),
            )
            snapshot_id = int(cursor.lastrowid)
            connection.executemany(
                """
                INSERT INTO discovery_podcast_rankings(
                    snapshot_id, position, podcast_id, external_id,
                    categories_json, provider_score
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        snapshot_id,
                        entry.position,
                        entry.podcast_id,
                        entry.external_id,
                        json.dumps(entry.categories, ensure_ascii=False),
                        entry.provider_score,
                    )
                    for entry in entries
                ],
            )
            connection.executemany(
                """
                INSERT INTO discovery_snapshot_failures(
                    snapshot_id, external_id, title, error_message
                ) VALUES (?, ?, ?, ?)
                """,
                [
                    (
                        snapshot_id,
                        failure.external_id,
                        failure.title,
                        failure.error[:1000],
                    )
                    for failure in failures
                ],
            )
        return snapshot_id

    def current_snapshots(self, storefront: str | None):
        clauses = ["snapshot.kind='POPULAR_PODCASTS'", "snapshot.status='SUCCEEDED'"]
        params: list[object] = []
        if storefront:
            clauses.append("snapshot.storefront=?")
            params.append(storefront.lower())
        with self.database.connect() as connection:
            return tuple(
                connection.execute(
                    f"""
                    SELECT id, provider, storefront, kind, source_url, status,
                           fetched_at, expires_at, item_count, error_message, failure_count
                    FROM (
                        SELECT snapshot.*,
                               ROW_NUMBER() OVER (
                                   PARTITION BY snapshot.provider, snapshot.storefront
                                   ORDER BY snapshot.fetched_at DESC, snapshot.id DESC
                               ) AS rn
                        FROM discovery_snapshots snapshot
                        WHERE {" AND ".join(clauses)}
                    ) ranked_snapshots
                    WHERE rn=1
                    ORDER BY storefront, provider
                    """,
                    params,
                ).fetchall()
            )

    def all_facts(self, *, snapshots, category: str | None = None) -> tuple[RankedPodcastFact, ...]:
        """Every chart position (a podcast may chart in several storefronts), for fusion."""
        source_queues = self._source_queues(snapshots=snapshots, category=category)
        return tuple(fact for queue in source_queues.values() for fact in queue)

    def _source_queues(self, *, snapshots, category: str | None):
        if not snapshots:
            return {}
        snapshot_ids = tuple(int(snapshot["id"]) for snapshot in snapshots)
        placeholders = ",".join("?" for _ in snapshot_ids)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT ranking.podcast_id, ranking.position, ranking.categories_json,
                       ranking.provider_score, snapshot.provider, snapshot.storefront
                FROM discovery_podcast_rankings ranking
                JOIN discovery_snapshots snapshot ON snapshot.id=ranking.snapshot_id
                JOIN corpus_podcast_memberships membership
                    ON membership.podcast_id=ranking.podcast_id
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                WHERE ranking.snapshot_id IN ({placeholders}) AND corpus.slug='public'
                ORDER BY snapshot.storefront, snapshot.provider, ranking.position
                """,
                snapshot_ids,
            ).fetchall()
        source_queues: dict[tuple[str, str], deque[RankedPodcastFact]] = defaultdict(deque)
        normalized_category = category.casefold() if category else None
        for row in rows:
            row_categories = categories(row["categories_json"])
            if normalized_category and normalized_category not in {
                item.casefold() for item in row_categories
            }:
                continue
            storefront = str(row["storefront"])
            provider = str(row["provider"])
            source_queues[(storefront, provider)].append(
                RankedPodcastFact(
                    podcast_id=int(row["podcast_id"]),
                    provider=provider,
                    storefront=storefront,
                    source_position=int(row["position"]),
                    categories=row_categories,
                    provider_score=(
                        float(row["provider_score"]) if row["provider_score"] is not None else None
                    ),
                )
            )

        return source_queues

    def mixed_rankings(
        self,
        *,
        snapshots,
        limit: int,
        category: str | None = None,
    ) -> tuple[RankedPodcastFact, ...]:
        source_queues = self._source_queues(snapshots=snapshots, category=category)
        if not source_queues:
            return ()
        # Interleave providers at one storefront before applying storefront quotas.
        queues: dict[str, deque[RankedPodcastFact]] = defaultdict(deque)
        for storefront in sorted({key[0] for key in source_queues}):
            provider_keys = sorted(key for key in source_queues if key[0] == storefront)
            while any(source_queues[key] for key in provider_keys):
                for key in provider_keys:
                    if source_queues[key]:
                        queues[storefront].append(source_queues[key].popleft())

        ordered_storefronts = self.ordered_storefronts(tuple(queues))
        selected: list[RankedPodcastFact] = []
        seen_podcasts: set[int] = set()
        while any(queues.values()) and len(selected) < limit:
            progressed = False
            for country in ordered_storefronts:
                accepted = 0
                queue = queues[country]
                while queue and accepted < STOREFRONT_WEIGHTS.get(country, 1):
                    ranking = queue.popleft()
                    progressed = True
                    if ranking.podcast_id in seen_podcasts:
                        continue
                    seen_podcasts.add(ranking.podcast_id)
                    selected.append(ranking)
                    accepted += 1
                    if len(selected) == limit:
                        break
                if len(selected) == limit:
                    break
            if not progressed:
                break
        return tuple(selected)

    @staticmethod
    def ordered_storefronts(storefronts: tuple[str, ...]) -> tuple[str, ...]:
        available = set(storefronts)
        preferred = [country for country, _ in DEFAULT_STOREFRONT_MIX if country in available]
        preferred.extend(sorted(available.difference(preferred)))
        return tuple(preferred)
