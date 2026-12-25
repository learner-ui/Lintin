"""Popularity v4 (ADR 0002): pure scoring over chart ranks, freshness and in-site activity.

Chart positions from different sources are not comparable numbers, so podcasts are fused by
weighted Reciprocal Rank Fusion; our own users' follows, processing and listening act as a
bounded boost that matters more as the community grows. Nothing here reads the database.
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime

from podcast_news_lab.discovery.contracts import DiscoveryEpisode
from podcast_news_lab.discovery.snapshot_store import RankedPodcastFact

RRF_K = 10
STALE_AFTER_DAYS = 60
EPISODE_HALF_LIFE_DAYS = 3.0
EPISODES_PER_PODCAST = 2


@dataclass(frozen=True)
class SiteSignals:
    """Aggregates across all users; never per-user data and never private episodes."""

    podcast_followers: Mapping[int, int] = field(default_factory=dict)
    podcast_processed: Mapping[int, int] = field(default_factory=dict)
    episode_activity: Mapping[int, float] = field(default_factory=dict)


def _age_days(value: str | None, now: datetime) -> float | None:
    if not value:
        return None
    try:
        published = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if published.tzinfo is None:
        published = published.replace(tzinfo=UTC)
    return max(0.0, (now - published).total_seconds() / 86400)


def podcast_scores(
    rankings: Iterable[RankedPodcastFact],
    *,
    storefront_weights: Mapping[str, float],
    signals: SiteSignals,
    latest_published: Mapping[int, str | None],
    now: datetime,
) -> dict[int, float]:
    scores: dict[int, float] = defaultdict(float)
    for fact in rankings:
        weight = storefront_weights.get(fact.storefront, 1.0)
        scores[fact.podcast_id] += weight / (RRF_K + fact.source_position)
    for podcast_id in list(scores):
        # Site activity is capped so a handful of users cannot outrank the charts outright.
        scores[podcast_id] += min(
            0.15, 0.04 * math.log1p(signals.podcast_followers.get(podcast_id, 0))
        )
        scores[podcast_id] += min(
            0.1, 0.03 * math.log1p(signals.podcast_processed.get(podcast_id, 0))
        )
        age = _age_days(latest_published.get(podcast_id), now)
        if age is not None and age > STALE_AFTER_DAYS:
            scores[podcast_id] *= 0.5
    return dict(scores)


def rerank_podcasts(
    rankings: tuple[RankedPodcastFact, ...],
    scores: Mapping[int, float],
    *,
    storefront_weights: Mapping[str, float],
) -> tuple[RankedPodcastFact, ...]:
    """One fact per podcast, ordered by fused score. The shown source is the chart that
    contributed most, not merely the smallest position number."""

    def contribution(fact: RankedPodcastFact) -> float:
        return storefront_weights.get(fact.storefront, 1.0) / (RRF_K + fact.source_position)

    best: dict[int, RankedPodcastFact] = {}
    for fact in rankings:
        current = best.get(fact.podcast_id)
        if current is None or contribution(fact) > contribution(current):
            best[fact.podcast_id] = fact
    return tuple(
        sorted(
            best.values(),
            key=lambda fact: (
                -scores.get(fact.podcast_id, 0.0),
                fact.source_position,
                fact.podcast_id,
            ),
        )
    )


def episode_score(
    episode: DiscoveryEpisode,
    *,
    podcast_score: float,
    best_podcast_score: float,
    activity: float,
    now: datetime,
) -> float:
    popularity = podcast_score / best_podcast_score if best_podcast_score > 0 else 0.0
    age = _age_days(episode.published_at, now)
    freshness = 0.5 ** ((age if age is not None else 365) / EPISODE_HALF_LIFE_DAYS)
    engagement = min(1.0, math.log1p(activity) / math.log1p(10))
    return 0.55 * popularity + 0.45 * freshness + 0.5 * engagement


def order_popular_episodes(
    episodes: Iterable[DiscoveryEpisode],
    *,
    podcast_scores: Mapping[int, float],
    signals: SiteSignals,
    now: datetime,
    limit: int,
) -> tuple[DiscoveryEpisode, ...]:
    candidates = list({episode.id: episode for episode in episodes}.values())
    best = max(podcast_scores.values(), default=0.0)
    ranked = sorted(
        candidates,
        key=lambda episode: (
            -episode_score(
                episode,
                podcast_score=podcast_scores.get(episode.podcast_id, 0.0),
                best_podcast_score=best,
                activity=signals.episode_activity.get(episode.id, 0.0),
                now=now,
            ),
            episode.id,
        ),
    )
    # Diversity first: every podcast's best episode in score order, then second episodes.
    by_round: list[list[DiscoveryEpisode]] = [[] for _ in range(EPISODES_PER_PODCAST)]
    counts: Counter[int] = Counter()
    for episode in ranked:
        if counts[episode.podcast_id] < EPISODES_PER_PODCAST:
            by_round[counts[episode.podcast_id]].append(episode)
            counts[episode.podcast_id] += 1
    return tuple(episode for round_items in by_round for episode in round_items)[:limit]


def co_follow_scores(user_follows: set[int], others: Mapping[int, set[int]]) -> dict[int, float]:
    """Podcasts followed by people who share follows with this user, damped by list size."""
    scores: dict[int, float] = defaultdict(float)
    for follows in others.values():
        overlap = len(user_follows & follows)
        if not overlap:
            continue
        for podcast_id in follows - user_follows:
            scores[podcast_id] += overlap / math.sqrt(len(follows))
    return dict(scores)
