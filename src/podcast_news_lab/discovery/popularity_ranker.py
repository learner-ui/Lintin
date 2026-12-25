"""Popularity v4 assembly: chart facts + in-site signals -> ranked podcasts (ADR 0002)."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any

from podcast_news_lab.discovery.podcast_identity_store import PodcastIdentityStore
from podcast_news_lab.discovery.popularity import SiteSignals, podcast_scores, rerank_podcasts
from podcast_news_lab.discovery.site_signals_store import SiteSignalsStore
from podcast_news_lab.discovery.snapshot_store import (
    STOREFRONT_WEIGHTS,
    RankedPodcastFact,
    SQLiteDiscoverySnapshotStore,
)


def _merge_counts(counts: Mapping[int, int], aliases: Mapping[int, int]) -> dict[int, int]:
    merged: dict[int, int] = defaultdict(int)
    for podcast_id, count in counts.items():
        merged[aliases.get(podcast_id, podcast_id)] += count
    return dict(merged)


class PopularityRanker:
    def __init__(self, snapshots: SQLiteDiscoverySnapshotStore, site: SiteSignalsStore) -> None:
        self.snapshots = snapshots
        self.site = site
        self.identities = PodcastIdentityStore(site.database)

    def rank(
        self, snapshots, *, category: str | None = None
    ) -> tuple[tuple[RankedPodcastFact, ...], dict[str, Any]]:
        now = datetime.now(UTC)
        raw_signals = self.site.load(now)
        raw_facts = self.snapshots.all_facts(snapshots=snapshots, category=category)
        # One show charted by Apple and Xiaoyuzhou is fused into a single record.
        aliases = self.identities.aliases(fact.podcast_id for fact in raw_facts)
        facts = tuple(
            replace(fact, podcast_id=aliases[fact.podcast_id])
            if fact.podcast_id in aliases
            else fact
            for fact in raw_facts
        )
        signals = SiteSignals(
            podcast_followers=_merge_counts(raw_signals.podcast_followers, aliases),
            podcast_processed=_merge_counts(raw_signals.podcast_processed, aliases),
            episode_activity=raw_signals.episode_activity,
        )
        scores = podcast_scores(
            facts,
            storefront_weights=STOREFRONT_WEIGHTS,
            signals=signals,
            latest_published=self.site.latest_published(tuple({f.podcast_id for f in facts})),
            now=now,
        )
        ranked = rerank_podcasts(facts, scores, storefront_weights=STOREFRONT_WEIGHTS)
        return ranked, {"scores": scores, "signals": signals, "now": now, "aliases": aliases}
