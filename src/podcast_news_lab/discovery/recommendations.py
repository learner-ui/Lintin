"""Deterministic local discovery recommendations; no model or network calls."""

import hashlib
import math
from collections import Counter
from datetime import UTC, datetime

from podcast_news_lab.discovery.contracts import DiscoveryEpisode


def recommend(
    episodes: tuple[DiscoveryEpisode, ...],
    affinity: dict[str, float],
    *,
    podcast_weights: dict[int, float] | None = None,
    excluded: set[int] | None = None,
    limit: int = 18,
    day: str | None = None,
    followed: frozenset[int] = frozenset(),
    similar: dict[int, float] | None = None,
    activity: dict[int, float] | None = None,
) -> tuple[DiscoveryEpisode, ...]:
    """For You v4 (ADR 0002): v3 interest plus co-follow similarity and in-site activity.

    Followed shows already appear in Updates, so at most a third of the slots go to them
    while other candidates remain; the rest favours new shows in the categories you like.
    """
    day = day or datetime.now(UTC).date().isoformat()
    target_date = datetime.fromisoformat(day).date()
    day_prefix = f"{day}:"
    weights = podcast_weights or {}
    excluded = excluded or set()
    similar = similar or {}
    activity = activity or {}
    followed_cap = math.ceil(limit / 3) if followed else limit
    candidates = list({e.id: e for e in episodes if e.id not in excluded}.values())
    if limit <= 0 or not candidates:
        return ()

    scored_entries: list[tuple[float, str, float, DiscoveryEpisode]] = []
    for e in candidates:
        item_interest = (
            min(weights.get(e.podcast_id, 0), 12)
            + min(affinity.get((e.category or "").casefold(), 0), 12)
            + min(similar.get(e.podcast_id, 0) * 4, 6)
        )
        try:
            pub_raw = e.published_at
            pub_date = datetime.fromisoformat(
                f"{pub_raw[:-1]}+00:00" if pub_raw.endswith("Z") else pub_raw
            ).date()
            age = max(0, (target_date - pub_date).days)
        except ValueError:
            age = 3650
        item_score = (
            item_interest
            + 3 / (1 + age / 30)
            + 2 / (1 + (e.podcast_rank or 100) / 10)
            + min(math.log1p(activity.get(e.id, 0)) * 1.5, 3)
        )
        item_tie = hashlib.sha256(f"{day_prefix}{e.id}".encode()).hexdigest()
        scored_entries.append((-item_score, item_tie, item_interest, e))

    scored_entries.sort(key=lambda entry: (entry[0], entry[1]))
    ranked = [entry[3] for entry in scored_entries]
    # Every fourth slot explores outside known interests when such content exists.
    exploration = [
        entry[3]
        for entry in sorted(
            (entry for entry in scored_entries if entry[2] == 0),
            key=lambda entry: entry[1],
        )
    ]
    selected: list[DiscoveryEpisode] = []
    seen: set[int] = set()
    counts: Counter[int] = Counter()
    for position in range(limit):
        pool = exploration if position % 4 == 3 and exploration else ranked

        followed_used = sum(counts[podcast_id] for podcast_id in followed)

        def eligible(e, *, allow_followed=False, used=followed_used):
            if e.id in seen or counts[e.podcast_id] >= 2:
                return False
            return allow_followed or e.podcast_id not in followed or used < followed_cap

        choice = next((e for e in pool if eligible(e)), None)
        if choice is None:
            choice = next((e for e in ranked if eligible(e)), None)
        if choice is None:
            # Fewer other candidates than slots: followed shows fill the remainder.
            choice = next((e for e in ranked if eligible(e, allow_followed=True)), None)
        if choice is None:
            break
        selected.append(choice)
        seen.add(choice.id)
        counts[choice.podcast_id] += 1
    return tuple(selected)
