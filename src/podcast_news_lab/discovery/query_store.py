from __future__ import annotations

from collections import Counter, defaultdict, deque
from collections.abc import Callable, Iterable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id
from podcast_news_lab.accounts.visibility import public_episode_sql, visible_episode_sql
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.contracts import (
    DiscoveryEpisode,
    DiscoveryMetadata,
    DiscoveryPodcast,
    DiscoverySourceSnapshot,
)
from podcast_news_lab.discovery.podcast_identity import normalize_text
from podcast_news_lab.discovery.popularity import (
    EPISODES_PER_PODCAST,
    SiteSignals,
    co_follow_scores,
    order_popular_episodes,
)
from podcast_news_lab.discovery.projections import episode_from_row
from podcast_news_lab.discovery.providers import XYZRANK_PROVIDER, YOUTUBE_DISCOVERY_PROVIDER
from podcast_news_lab.discovery.recommendation_store import DiscoveryRecommendationStore
from podcast_news_lab.discovery.recommendations import recommend
from podcast_news_lab.discovery.snapshot_store import (
    DEFAULT_STOREFRONT_MIX,
    POPULAR_EPISODE_SOURCE_MIX,
    RankedPodcastFact,
)


class SQLiteDiscoveryQueryStore:
    """Read public discovery projections without owning snapshot mutations."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def popular_podcasts(
        self,
        *,
        rankings: tuple[RankedPodcastFact, ...],
    ) -> tuple[DiscoveryPodcast, ...]:
        if not rankings:
            return ()
        podcast_ids = tuple(item.podcast_id for item in rankings)
        placeholders = ",".join("?" for _ in podcast_ids)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT podcast.id, podcast.title, podcast.author, podcast.image_url,
                       podcast.feed_url,
                       COUNT(episode.id) AS episode_count,
                       MAX(episode.published_at) AS latest_published_at
                FROM podcasts podcast
                JOIN corpus_podcast_memberships membership
                    ON membership.podcast_id=podcast.id
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                LEFT JOIN episodes episode ON episode.podcast_id=podcast.id
                  AND {public_episode_sql("episode.id")}
                WHERE podcast.id IN ({placeholders}) AND corpus.slug='public'
                GROUP BY podcast.id
                """,
                podcast_ids,
            ).fetchall()
        rows_by_id = {int(row["id"]): row for row in rows}
        results: list[DiscoveryPodcast] = []
        for mixed_rank, ranking in enumerate(rankings, start=1):
            row = rows_by_id.get(ranking.podcast_id)
            if row is None:
                continue
            results.append(
                DiscoveryPodcast(
                    id=int(row["id"]),
                    title=str(row["title"]),
                    author=str(row["author"]) if row["author"] else None,
                    image_url=str(row["image_url"]) if row["image_url"] else None,
                    feed_url=str(row["feed_url"]),
                    episode_count=int(row["episode_count"]),
                    latest_published_at=(
                        str(row["latest_published_at"]) if row["latest_published_at"] else None
                    ),
                    category=ranking.categories[0] if ranking.categories else None,
                    rank=mixed_rank,
                    source_storefront=ranking.storefront,
                    source_rank=ranking.source_position,
                    source_provider=ranking.provider,
                    source_score=ranking.provider_score,
                )
            )
        return tuple(results)

    def popular_episodes(
        self,
        *,
        rankings: tuple[RankedPodcastFact, ...],
        limit: int,
        category: str | None = None,
        scores: dict[int, float] | None = None,
        signals: SiteSignals | None = None,
        now: datetime | None = None,
        aliases: Mapping[int, int] | None = None,
        episode_rows: Sequence[Any] | None = None,
    ) -> tuple[DiscoveryEpisode, ...]:
        rows = (
            episode_rows
            if episode_rows is not None
            else (
                self.public_episode_rows(
                    snapshot_id=None,
                    podcast_ids=tuple(item.podcast_id for item in rankings),
                )
                if rankings
                else ()
            )
        )
        ranking_by_podcast = {
            item.podcast_id: (mixed_rank, item) for mixed_rank, item in enumerate(rankings, start=1)
        }
        by_podcast: dict[int, list[DiscoveryEpisode]] = defaultdict(list)
        for row in rows:
            mixed_rank, ranking = ranking_by_podcast[int(row["podcast_id"])]
            by_podcast[int(row["podcast_id"])].append(
                episode_from_row(
                    row,
                    category=ranking.categories[0] if ranking.categories else None,
                    podcast_rank=mixed_rank,
                    source_storefront=ranking.storefront,
                    source_rank=ranking.source_position,
                    source_provider=ranking.provider,
                    source_score=ranking.provider_score,
                )
            )
        ordered: list[DiscoveryEpisode] = []
        if scores is not None:
            # v4: podcast popularity, episode freshness and in-site activity (ADR 0002).
            ordered = list(
                order_popular_episodes(
                    (episode for group in by_podcast.values() for episode in group),
                    podcast_scores=scores,
                    signals=signals or SiteSignals(),
                    now=now or datetime.now(UTC),
                    limit=limit,
                )
            )
        while by_podcast and len(ordered) < limit and scores is None:
            for ranking in rankings:
                group = by_podcast.get(ranking.podcast_id)
                if not group:
                    continue
                ordered.append(group.pop(0))
                if not group:
                    del by_podcast[ranking.podcast_id]
                if len(ordered) == limit:
                    break
        podcast_episodes = tuple(ordered)
        if category:
            return podcast_episodes
        # Each episode-level chart is its own queue (ADR 0002): Xiaoyuzhou play counts and
        # YouTube searches never borrow each other's slots.
        xiaoyuzhou_episodes = self._popular_snapshot_episodes(XYZRANK_PROVIDER, limit=limit)
        youtube_episodes = self._popular_snapshot_episodes(YOUTUBE_DISCOVERY_PROVIDER, limit=limit)
        if not youtube_episodes and not xiaoyuzhou_episodes:
            return podcast_episodes
        source_queues = {
            "podcast": deque(podcast_episodes),
            "xiaoyuzhou": deque(xiaoyuzhou_episodes),
            "youtube": deque(youtube_episodes),
        }
        mixed: list[DiscoveryEpisode] = []
        seen_episodes: set[object] = set()
        per_show: Counter[int] = Counter()
        aliases = aliases or {}
        while any(source_queues.values()) and len(mixed) < limit:
            progressed = False
            for source, quota in POPULAR_EPISODE_SOURCE_MIX:
                queue = source_queues[source]
                accepted = 0
                while queue and accepted < quota and len(mixed) < limit:
                    episode = queue.popleft()
                    progressed = True
                    # The same show's episode can arrive from its Apple feed and from the
                    # Xiaoyuzhou chart as two rows; across queues a show keeps its 2-item cap.
                    show = aliases.get(episode.podcast_id, episode.podcast_id)
                    title = normalize_text(episode.title)
                    keys = {episode.id, (show, title)} if title else {episode.id}
                    if keys & seen_episodes or per_show[show] >= EPISODES_PER_PODCAST:
                        continue
                    seen_episodes.update(keys)
                    per_show[show] += 1
                    mixed.append(episode)
                    accepted += 1
            if not progressed:
                break
        return tuple(mixed)

    def _popular_snapshot_episodes(
        self, provider: str, *, limit: int
    ) -> tuple[DiscoveryEpisode, ...]:
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                WITH latest_snapshots AS (
                    SELECT id, provider, scope FROM (
                        SELECT id, provider, scope,
                               ROW_NUMBER() OVER (
                                   PARTITION BY provider, scope
                                   ORDER BY fetched_at DESC, id DESC
                               ) AS rn
                        FROM discovery_episode_snapshots
                        WHERE kind='POPULAR_EPISODES'
                          AND provider=?
                          AND status='SUCCEEDED'
                    )
                    WHERE rn=1
                )
                SELECT episode.id, episode.podcast_id, episode.title,
                       episode.published_at, episode.description,
                       episode.duration_seconds, podcast.title AS podcast_title,
                       podcast.image_url AS podcast_image_url,
                       COALESCE(import.image_url, episode.image_url) AS episode_image_url,
                       import.source_url AS row_source_url,
                       membership.processing_status,
                       ranking.position AS source_rank,
                       ranking.provider_score, snapshot.provider, snapshot.scope,
                       NULL AS podcast_rank, '[]' AS categories_json
                FROM latest_snapshots snapshot
                JOIN discovery_episode_rankings ranking
                    ON ranking.snapshot_id=snapshot.id
                JOIN episodes episode ON episode.id=ranking.episode_id
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                JOIN search_corpora corpus
                    ON corpus.id=membership.corpus_id AND corpus.slug='public'
                LEFT JOIN episode_import_metadata import ON import.episode_id=episode.id
                WHERE {public_episode_sql('episode.id')}
                ORDER BY ranking.position
                LIMIT ?
                """,
                (provider, limit),
            ).fetchall()
        return tuple(
            episode_from_row(
                row,
                source_storefront=str(row["scope"]),
                source_rank=int(row["source_rank"]),
                source_provider=str(row["provider"]),
                source_score=(
                    float(row["provider_score"]) if row["provider_score"] is not None else None
                ),
            )
            for row in rows
        )

    def latest_episodes(self, *, limit: int) -> tuple[DiscoveryEpisode, ...]:
        if limit < 1:
            return ()
        visible = (
            public_episode_sql("audio.episode_id")
            if current_actor().guest
            else visible_episode_sql("audio.episode_id", current_user_id())
        )
        selected_ids: list[int] = []
        with self.database.connect() as connection:
            # Deferred join: scan only lightweight candidate columns first, stop as soon as
            # `limit` playable items are found, and materialize descriptions/joins only for
            # the winning episode IDs.
            cursor = connection.execute(
                f"""
                WITH candidates AS (
                    SELECT audio.episode_id,
                           CASE WHEN audio.status='succeeded' THEN audio.path ELSE NULL END
                               AS audio_path,
                           audio.status AS audio_status,
                           (
                               SELECT MAX(ts) FROM (
                                   SELECT COALESCE(job.finished_at, run.finished_at,
                                                   request.requested_at) AS ts
                                   FROM user_episode_processing_requests request
                                   JOIN asr_runs run ON run.id=request.asr_run_id
                                   JOIN processing_jobs job ON job.id=run.processing_job_id
                                   WHERE request.episode_id=audio.episode_id
                                     AND run.status='SUCCEEDED' AND job.status='SUCCEEDED'
                                   UNION ALL
                                   SELECT knowledge.finished_at AS ts
                                   FROM ai_runs knowledge
                                   WHERE knowledge.episode_id=audio.episode_id
                                     AND knowledge.task IN ('knowledge', 'knowledge.reduce')
                                     AND knowledge.status='SUCCEEDED'
                               )
                           ) AS processed_at,
                           (
                               EXISTS (
                                   SELECT 1 FROM user_episode_processing_requests request
                                   JOIN asr_runs run ON run.id=request.asr_run_id
                                   JOIN processing_jobs job ON job.id=run.processing_job_id
                                   WHERE request.episode_id=audio.episode_id
                                     AND run.status='SUCCEEDED' AND job.status='SUCCEEDED'
                               )
                               OR EXISTS (
                                   SELECT 1 FROM ai_runs knowledge
                                   WHERE knowledge.episode_id=audio.episode_id
                                     AND knowledge.task IN ('knowledge', 'knowledge.reduce')
                                     AND knowledge.status='SUCCEEDED'
                               )
                           ) AS is_processed
                    FROM artifacts audio
                    WHERE audio.kind='audio'
                      AND audio.status IN ('succeeded', 'purged')
                      AND audio.size_bytes>0
                      AND (
                          (audio.status='succeeded' AND audio.path IS NOT NULL
                           AND trim(audio.path)<>'')
                          OR audio.status='purged'
                      )
                      AND EXISTS(
                          SELECT 1 FROM segments segment WHERE segment.episode_id=audio.episode_id
                      )
                      AND EXISTS(
                          SELECT 1 FROM transcript_chunks chunk
                          WHERE chunk.episode_id=audio.episode_id
                            AND chunk.source_layer='corrected'
                      )
                      AND {visible}
                )
                SELECT episode.id, candidates.audio_status, candidates.audio_path
                FROM candidates
                CROSS JOIN episodes episode ON episode.id=candidates.episode_id
                WHERE candidates.is_processed=1
                  AND (
                      candidates.audio_status='succeeded'
                      OR (
                          candidates.audio_status='purged'
                          AND (
                              lower(COALESCE(episode.enclosure_url, '')) LIKE 'http://%'
                              OR lower(COALESCE(episode.enclosure_url, '')) LIKE 'https://%'
                          )
                      )
                  )
                ORDER BY candidates.processed_at DESC, episode.id DESC
                """  # noqa: S608 - session integer only
            )
            for row in cursor:
                if row["audio_status"] == "purged" or (
                    row["audio_path"] and Path(str(row["audio_path"])).is_file()
                ):
                    selected_ids.append(int(row["id"]))
                    if len(selected_ids) >= limit:
                        break
            if not selected_ids:
                return ()
            placeholders = ",".join("?" for _ in selected_ids)
            detail_rows = connection.execute(
                f"""
                SELECT episode.id, episode.podcast_id, episode.title,
                       episode.published_at, episode.description,
                       episode.duration_seconds, podcast.title AS podcast_title,
                       podcast.image_url AS podcast_image_url,
                       COALESCE(import.image_url, episode.image_url) AS episode_image_url,
                       import.source_url AS row_source_url,
                       'SEARCHABLE' AS processing_status,
                       COALESCE(
                           import.source_type,
                           (
                               SELECT membership.discovery_source
                               FROM search_corpora corpus
                               JOIN corpus_episode_memberships membership
                                 ON membership.corpus_id=corpus.id
                                AND membership.episode_id=episode.id
                               WHERE corpus.slug='public'
                               LIMIT 1
                           ),
                           'library'
                       ) AS row_source_provider,
                       NULL AS podcast_rank, '[]' AS categories_json
                FROM episodes episode
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                LEFT JOIN episode_import_metadata import ON import.episode_id=episode.id
                WHERE episode.id IN ({placeholders})
                """,  # noqa: S608 - placeholders only
                selected_ids,
            ).fetchall()
        by_id = {int(row["id"]): row for row in detail_rows}
        return tuple(episode_from_row(by_id[eid]) for eid in selected_ids if eid in by_id)

    def user_processed_episode_rows(self):
        with self.database.connect() as connection:
            return connection.execute(self._user_processed_episode_sql()).fetchall()

    @staticmethod
    def _user_processed_episode_sql() -> str:
        # Shared "processed by someone" shelf: never other users' private episodes.
        # Guests have no visibility grants, so they read the strictly-public predicate.
        visible = (
            public_episode_sql("audio.episode_id")
            if current_actor().guest
            else visible_episode_sql("audio.episode_id", current_user_id())
        )
        return f"""
                WITH candidates AS (
                    SELECT audio.episode_id,
                           CASE WHEN audio.status='succeeded' THEN audio.path ELSE NULL END
                               AS audio_path,
                           audio.status AS audio_status,
                           (
                               SELECT MAX(ts) FROM (
                                   SELECT COALESCE(job.finished_at, run.finished_at,
                                                   request.requested_at) AS ts
                                   FROM user_episode_processing_requests request
                                   JOIN asr_runs run ON run.id=request.asr_run_id
                                   JOIN processing_jobs job ON job.id=run.processing_job_id
                                   WHERE request.episode_id=audio.episode_id
                                     AND run.status='SUCCEEDED' AND job.status='SUCCEEDED'
                                   UNION ALL
                                   -- Episodes processed elsewhere and migrated with their results
                                   -- count once their knowledge generation succeeded (ADR 0002).
                                   SELECT knowledge.finished_at AS ts
                                   FROM ai_runs knowledge
                                   WHERE knowledge.episode_id=audio.episode_id
                                     AND knowledge.task IN ('knowledge', 'knowledge.reduce')
                                     AND knowledge.status='SUCCEEDED'
                               )
                           ) AS processed_at,
                           (
                               EXISTS (
                                   SELECT 1 FROM user_episode_processing_requests request
                                   JOIN asr_runs run ON run.id=request.asr_run_id
                                   JOIN processing_jobs job ON job.id=run.processing_job_id
                                   WHERE request.episode_id=audio.episode_id
                                     AND run.status='SUCCEEDED' AND job.status='SUCCEEDED'
                               )
                               OR EXISTS (
                                   SELECT 1 FROM ai_runs knowledge
                                   WHERE knowledge.episode_id=audio.episode_id
                                     AND knowledge.task IN ('knowledge', 'knowledge.reduce')
                                     AND knowledge.status='SUCCEEDED'
                               )
                           ) AS is_processed
                    FROM artifacts audio
                    WHERE audio.kind='audio'
                      AND audio.status IN ('succeeded', 'purged')
                      AND audio.size_bytes>0
                      AND (
                          (audio.status='succeeded' AND audio.path IS NOT NULL
                           AND trim(audio.path)<>'')
                          OR audio.status='purged'
                      )
                      AND EXISTS(
                          SELECT 1 FROM segments segment WHERE segment.episode_id=audio.episode_id
                      )
                      AND EXISTS(
                          SELECT 1 FROM transcript_chunks chunk
                          WHERE chunk.episode_id=audio.episode_id
                            AND chunk.source_layer='corrected'
                      )
                      AND {visible}
                )
                SELECT episode.id, episode.podcast_id, episode.title,
                       episode.published_at, episode.description,
                       episode.duration_seconds, podcast.title AS podcast_title,
                       podcast.image_url AS podcast_image_url,
                       COALESCE(import.image_url, episode.image_url) AS episode_image_url,
                       import.source_url AS row_source_url,
                       'SEARCHABLE' AS processing_status,
                       COALESCE(
                           import.source_type,
                           (
                               SELECT membership.discovery_source
                               FROM search_corpora corpus
                               JOIN corpus_episode_memberships membership
                                 ON membership.corpus_id=corpus.id
                                AND membership.episode_id=episode.id
                               WHERE corpus.slug='public'
                               LIMIT 1
                           ),
                           'library'
                       ) AS row_source_provider,
                       candidates.audio_path,
                       candidates.audio_status,
                       episode.enclosure_url AS enclosure_url,
                       NULL AS podcast_rank, '[]' AS categories_json
                FROM candidates
                CROSS JOIN episodes episode ON episode.id=candidates.episode_id
                CROSS JOIN podcasts podcast ON podcast.id=episode.podcast_id
                LEFT JOIN episode_import_metadata import ON import.episode_id=episode.id
                WHERE candidates.is_processed=1
                  AND (
                      candidates.audio_status='succeeded'
                      OR (
                          candidates.audio_status='purged'
                          AND (
                              lower(COALESCE(episode.enclosure_url, '')) LIKE 'http://%'
                              OR lower(COALESCE(episode.enclosure_url, '')) LIKE 'https://%'
                          )
                      )
                  )
                ORDER BY candidates.processed_at DESC, episode.id DESC
                """  # noqa: S608 - the predicate embeds a session integer only

    def podcast_episodes(self, *, podcast_id: int, limit: int) -> tuple[DiscoveryEpisode, ...]:
        rows = self.public_episode_rows(snapshot_id=None, podcast_id=podcast_id)
        return tuple(episode_from_row(row) for row in rows[:limit])

    def public_episode_rows(
        self,
        *,
        snapshot_id: int | None,
        podcast_id: int | None = None,
        podcast_ids: tuple[int, ...] | None = None,
    ):
        ranking_join = ""
        select_rank = "NULL AS podcast_rank, '[]' AS categories_json"
        params: list[object] = []
        order = "episode.published_at DESC, episode.id DESC"
        if snapshot_id is not None:
            ranking_join = (
                "JOIN discovery_podcast_rankings ranking "
                "ON ranking.podcast_id=podcast.id AND ranking.snapshot_id=?"
            )
            select_rank = "ranking.position AS podcast_rank, ranking.categories_json"
            params.append(snapshot_id)
            order = "ranking.position, episode.published_at DESC, episode.id DESC"
        clauses = ["corpus.slug='public'", public_episode_sql("episode.id")]
        if podcast_id is not None:
            clauses.append("episode.podcast_id=?")
            params.append(podcast_id)
        if podcast_ids:
            placeholders = ",".join("?" for _ in podcast_ids)
            clauses.append(f"episode.podcast_id IN ({placeholders})")
            params.extend(podcast_ids)
        with self.database.connect() as connection:
            return connection.execute(
                f"""
                SELECT episode.id, episode.podcast_id, episode.title,
                       episode.published_at, episode.description,
                       episode.duration_seconds, podcast.title AS podcast_title,
                       podcast.image_url AS podcast_image_url,
                       COALESCE(import.image_url, episode.image_url) AS episode_image_url,
                       import.source_url AS row_source_url,
                       membership.processing_status,
                       COALESCE(import.source_type, membership.discovery_source)
                           AS row_source_provider,
                       {select_rank}
                FROM episodes episode
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                LEFT JOIN episode_import_metadata import ON import.episode_id=episode.id
                {ranking_join}
                WHERE {" AND ".join(clauses)}
                ORDER BY {order}
                """,
                params,
            ).fetchall()

    def category_affinity(self, rankings: tuple[RankedPodcastFact, ...]) -> dict[str, float]:
        return DiscoveryRecommendationStore(self.database).signals(rankings)[1]

    @staticmethod
    def personalize(episodes, affinity, *, limit):
        return recommend(episodes, affinity, limit=limit)

    def for_you(
        self,
        rankings,
        *,
        limit=18,
        follows=None,
        scores=None,
        signals=None,
        now=None,
        aliases=None,
        episode_rows=None,
        popular_pool: Sequence[DiscoveryEpisode] | None = None,
        followed_episodes_loader: Callable[[tuple[int, ...]], Iterable[DiscoveryEpisode]]
        | None = None,
    ):
        # Guests have no listening history: the recommendation stays a public ranking
        # and never reads a member's follows, plays or exclusions (ADR 0001 游客预览).
        guest = current_actor().guest
        if guest:
            weights, affinity, excluded = {}, {}, set()
        else:
            weights, affinity, excluded = DiscoveryRecommendationStore(self.database).signals(
                rankings
            )
        # Larger public pool, including followed shows outside the current chart.
        pool = list(
            popular_pool
            if popular_pool is not None
            else self.popular_episodes(
                rankings=rankings,
                limit=120,
                scores=scores,
                signals=signals,
                now=now,
                aliases=aliases,
                episode_rows=episode_rows,
            )
        )
        known = {e.id for e in pool}
        followed = tuple(pid for pid, weight in weights.items() if weight > 0)
        if followed:
            if followed_episodes_loader is not None:
                for ep in followed_episodes_loader(followed):
                    if ep.id not in known:
                        pool.append(ep)
                        known.add(ep.id)
            else:
                for row in self.public_episode_rows(snapshot_id=None, podcast_ids=followed):
                    if int(row["id"]) not in known:
                        pool.append(episode_from_row(row))
                        known.add(int(row["id"]))
        follows = follows or {}
        if guest:
            user_follows: set[int] = set()
            other_follows: dict[int, set[int]] = {}
        else:
            user_follows = follows.get(current_user_id(), set())
            other_follows = {
                user: items for user, items in follows.items() if user != current_user_id()
            }
        return recommend(
            tuple(pool),
            affinity,
            podcast_weights=weights,
            excluded=excluded,
            limit=limit,
            followed=frozenset(user_follows),
            similar=co_follow_scores(set(user_follows), other_follows),
            activity=(signals.episode_activity if signals is not None else None),
        )

    def metadata(self, snapshots) -> DiscoveryMetadata:
        with self.database.connect() as connection:
            counts = connection.execute(
                """
                SELECT
                    COALESCE((
                        SELECT COUNT(DISTINCT podcast_membership.podcast_id)
                        FROM corpus_podcast_memberships podcast_membership
                        WHERE podcast_membership.corpus_id=corpus.id
                    ), 0) AS podcasts,
                    COALESCE((
                        SELECT COUNT(DISTINCT episode_membership.episode_id)
                        FROM corpus_episode_memberships episode_membership
                        WHERE episode_membership.corpus_id=corpus.id
                    ), 0) AS episodes
                FROM search_corpora corpus
                WHERE corpus.slug='public'
                """
            ).fetchone()
            episode_snapshots = connection.execute(
                """
                SELECT id, provider, storefront, fetched_at, expires_at,
                       item_count, failure_count
                FROM (
                    SELECT id, provider, scope AS storefront, fetched_at, expires_at,
                           item_count, failure_count,
                           ROW_NUMBER() OVER (
                               PARTITION BY provider, scope
                               ORDER BY fetched_at DESC, id DESC
                           ) AS rn
                    FROM discovery_episode_snapshots
                    WHERE kind='POPULAR_EPISODES' AND status='SUCCEEDED'
                )
                WHERE rn=1
                """
            ).fetchall()
        all_snapshots = tuple(snapshots) + tuple(episode_snapshots)
        storefronts = self._ordered_storefronts(
            tuple(str(snapshot["storefront"]) for snapshot in all_snapshots)
        )
        storefront_order = {storefront: position for position, storefront in enumerate(storefronts)}
        ordered_snapshots = tuple(
            sorted(
                all_snapshots,
                key=lambda snapshot: (
                    storefront_order[str(snapshot["storefront"])],
                    str(snapshot["provider"]),
                ),
            )
        )
        providers = tuple(sorted({str(snapshot["provider"]) for snapshot in all_snapshots}))
        is_multi_source = len(snapshots) > 1
        has_youtube = bool(episode_snapshots)
        return DiscoveryMetadata(
            provider=providers[0] if len(providers) == 1 else None,
            storefront=storefronts[0] if len(storefronts) == 1 else None,
            generated_at=(
                max(str(snapshot["fetched_at"]) for snapshot in all_snapshots)
                if all_snapshots
                else None
            ),
            public_podcast_count=int(counts["podcasts"] or 0),
            public_episode_count=int(counts["episodes"] or 0),
            ranking_basis={
                "popular_podcasts": (
                    "weighted_provider_scope_interleave_v2"
                    if is_multi_source
                    else "external_chart_rank_v1"
                ),
                "popular_episodes": (
                    "podcast_chart_2_youtube_search_1_interleave_v3"
                    if has_youtube
                    else (
                        "weighted_provider_scope_ranked_podcast_recent_episode_round_robin_v2"
                        if is_multi_source
                        else "ranked_podcast_recent_episode_round_robin_v1"
                    )
                ),
                "for_you": "explicit_interest_diverse_daily_exploration_v3",
                "latest": "explicit_user_processed_complete_v3",
                "source_mix_policy": (
                    "storefront_weight_then_provider_round_robin_plus_youtube_2_to_1_v3"
                    if has_youtube
                    else "storefront_weight_then_provider_round_robin_v2"
                ),
                "storefront_mix": ",".join(
                    f"{country}:{weight}" for country, weight in DEFAULT_STOREFRONT_MIX
                ),
            },
            storefronts=storefronts,
            providers=providers,
            source_count=len(ordered_snapshots),
            source_snapshots=tuple(
                DiscoverySourceSnapshot(
                    snapshot_id=int(snapshot["id"]),
                    provider=str(snapshot["provider"]),
                    storefront=str(snapshot["storefront"]),
                    generated_at=str(snapshot["fetched_at"]),
                    expires_at=(str(snapshot["expires_at"]) if snapshot["expires_at"] else None),
                    item_count=int(snapshot["item_count"]),
                    failure_count=int(snapshot["failure_count"]),
                )
                for snapshot in ordered_snapshots
            ),
        )

    @staticmethod
    def _ordered_storefronts(storefronts: tuple[str, ...]) -> tuple[str, ...]:
        available = set(storefronts)
        preferred = [country for country, _ in DEFAULT_STOREFRONT_MIX if country in available]
        preferred.extend(sorted(available.difference(preferred)))
        return tuple(preferred)
