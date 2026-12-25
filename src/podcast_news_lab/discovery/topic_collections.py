from __future__ import annotations

import json
import re
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.discovery.topic_collection_store import TopicCollectionStore


@dataclass(frozen=True)
class TopicBrief:
    id: str
    name: str
    description: str
    keywords: tuple[str, ...]
    sort_order: int
    window_days: int
    min_episodes: int
    min_podcasts: int
    max_per_podcast: int
    limit: int
    required_keywords: tuple[str, ...] = ()


@dataclass(frozen=True)
class TopicCandidate:
    episode_id: int
    podcast_id: int
    podcast_title: str
    title: str
    description: str
    published_at: datetime
    source_type: str
    matched_keywords: tuple[str, ...]
    score: float


@dataclass(frozen=True)
class TopicCollectionOutcome:
    id: str
    name: str
    status: str
    episode_ids: tuple[int, ...]
    podcast_count: int
    source_types: tuple[str, ...]


def load_topic_briefs(path: Path) -> tuple[TopicBrief, ...]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or not isinstance(payload.get("topics"), list):
        raise ValueError("editorial topic file must contain a topics array")
    briefs: list[TopicBrief] = []
    for item in payload["topics"]:
        if not isinstance(item, dict):
            raise ValueError("each editorial topic must be an object")
        keywords = tuple(
            dict.fromkeys(
                str(keyword).strip().casefold()
                for keyword in item.get("keywords", [])
                if str(keyword).strip()
            )
        )
        brief = TopicBrief(
            id=str(item.get("id") or "").strip(),
            name=str(item.get("name") or "").strip(),
            description=str(item.get("description") or "").strip(),
            keywords=keywords,
            sort_order=int(item.get("sort_order") or 0),
            window_days=int(item.get("window_days") or 365),
            min_episodes=int(item.get("min_episodes") or 4),
            min_podcasts=int(item.get("min_podcasts") or 2),
            max_per_podcast=int(item.get("max_per_podcast") or 2),
            limit=int(item.get("limit") or 12),
            required_keywords=tuple(
                str(k).strip().casefold()
                for k in item.get("required_keywords", [])
                if str(k).strip()
            ),
        )
        if not brief.id or not brief.name or not brief.description or not brief.keywords:
            raise ValueError("topic id, name, description, and keywords are required")
        if not 1 <= brief.max_per_podcast <= brief.limit <= 50:
            raise ValueError(f"invalid selection limits for topic {brief.id}")
        if not 1 <= brief.min_podcasts <= brief.min_episodes <= brief.limit:
            raise ValueError(f"invalid publication thresholds for topic {brief.id}")
        if brief.window_days < 1:
            raise ValueError(f"window_days must be positive for topic {brief.id}")
        if any(existing.id == brief.id for existing in briefs):
            raise ValueError(f"duplicate topic id: {brief.id}")
        briefs.append(brief)
    return tuple(briefs)


def load_retired_collection_ids(path: Path) -> tuple[str, ...]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("editorial topic file must contain an object")
    values = payload.get("retire_collection_ids", [])
    if not isinstance(values, list):
        raise ValueError("retire_collection_ids must be an array")
    return tuple(dict.fromkeys(str(value).strip() for value in values if str(value).strip()))


def rank_topic_candidates(
    database: Database,
    brief: TopicBrief,
    *,
    now: datetime,
) -> tuple[TopicCandidate, ...]:
    cutoff = now.astimezone(UTC) - timedelta(days=brief.window_days)
    rows = TopicCollectionStore(database).candidates()

    ranked: list[TopicCandidate] = []
    for row in rows:
        try:
            published_at = _parse_datetime(str(row["published_at"]))
        except ValueError:
            continue
        if published_at < cutoff or published_at > now.astimezone(UTC):
            continue
        title = str(row["title"])
        description = str(row["description"] or "")
        title_folded = title.casefold()
        description_folded = re.sub(r"<[^>]+>", " ", description).casefold()[:1200]
        if brief.required_keywords and not any(
            _contains_keyword(title_folded, k.casefold()) for k in brief.required_keywords
        ):
            continue
        keywords = tuple(dict.fromkeys(k.casefold() for k in brief.keywords))
        title_matched = tuple(
            keyword for keyword in keywords if _contains_keyword(title_folded, keyword.casefold())
        )
        description_matched = tuple(
            keyword
            for keyword in keywords
            if _contains_keyword(description_folded, keyword.casefold())
        )
        matched = tuple(dict.fromkeys((*title_matched, *description_matched)))
        # Public metadata descriptions often contain unrelated news/boilerplate.
        # A collection must have a title-level topic anchor; description only ranks it.
        if not title_matched:
            continue
        # Presence, not repetitions or provider type, determines relevance.
        title_hits = min(len(title_matched), 3)
        description_hits = min(len(description_matched), 3)
        age_days = (now.astimezone(UTC) - published_at).total_seconds() / 86400
        freshness = max(0.0, 3.0 * (1 - age_days / brief.window_days))
        ranked.append(
            TopicCandidate(
                episode_id=int(row["id"]),
                podcast_id=int(row["podcast_id"]),
                podcast_title=str(row["podcast_title"]),
                title=title,
                description=description,
                published_at=published_at,
                source_type=str(row["source_type"]),
                matched_keywords=matched,
                score=title_hits * 8 + min(description_hits, 5) * 2 + freshness,
            )
        )
    ranked.sort(key=lambda item: item.episode_id, reverse=True)
    ranked.sort(key=lambda item: item.published_at, reverse=True)
    ranked.sort(key=lambda item: item.score, reverse=True)
    return tuple(ranked)


def select_diverse_candidates(
    candidates: tuple[TopicCandidate, ...],
    brief: TopicBrief,
) -> tuple[TopicCandidate, ...]:
    selected: list[TopicCandidate] = []
    podcast_counts: Counter[int] = Counter()
    titles: set[str] = set()
    for candidate in candidates:
        title_key = re.sub(r"[\W_]+", "", candidate.title.casefold())
        if title_key in titles:
            continue
        if podcast_counts[candidate.podcast_id] >= brief.max_per_podcast:
            continue
        selected.append(candidate)
        titles.add(title_key)
        podcast_counts[candidate.podcast_id] += 1
        if len(selected) >= brief.limit:
            break
    return tuple(selected)


def curate_topic_collections(
    database: Database,
    briefs: tuple[TopicBrief, ...],
    *,
    now: datetime | None = None,
    dry_run: bool = False,
    retire_collection_ids: tuple[str, ...] = (),
) -> tuple[TopicCollectionOutcome, ...]:
    timestamp = (now or datetime.now(UTC)).astimezone(UTC)
    store = SQLiteDiscoveryStore(database)
    outcomes: list[TopicCollectionOutcome] = []
    for brief in briefs:
        if TopicCollectionStore(database).is_manual(brief.id):
            outcomes.append(
                TopicCollectionOutcome(
                    id=brief.id,
                    name=brief.name,
                    status="manual_preserved",
                    episode_ids=(),
                    podcast_count=0,
                    source_types=(),
                )
            )
            continue
        selected = select_diverse_candidates(
            rank_topic_candidates(database, brief, now=timestamp),
            brief,
        )
        podcast_count = len({item.podcast_id for item in selected})
        source_types = tuple(dict.fromkeys(item.source_type for item in selected))
        publishable = len(selected) >= brief.min_episodes and podcast_count >= brief.min_podcasts
        if publishable and not dry_run:
            store.replace_editorial_collection(
                collection_id=brief.id,
                name=brief.name,
                episode_ids=tuple(item.episode_id for item in selected),
                description=brief.description,
                curator_name="Local editorial rules",
                selection_basis="metadata_topic_editorial_v3",
                automatic_only=True,
                sort_order=brief.sort_order,
            )
        elif not publishable and not dry_run:
            TopicCollectionStore(database).unpublish_automatic(brief.id)
        outcomes.append(
            TopicCollectionOutcome(
                id=brief.id,
                name=brief.name,
                status="ready" if publishable else "below_threshold",
                episode_ids=tuple(item.episode_id for item in selected),
                podcast_count=podcast_count,
                source_types=source_types,
            )
        )
    if not dry_run and retire_collection_ids and any(item.status == "ready" for item in outcomes):
        TopicCollectionStore(database).retire_explicit(retire_collection_ids)
    return tuple(outcomes)


def _parse_datetime(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _contains_keyword(text: str, keyword: str) -> bool:
    if keyword.isascii() and re.fullmatch(r"[a-z0-9 ._-]+", keyword):
        return re.search(rf"(?<![a-z0-9]){re.escape(keyword)}(?![a-z0-9])", text) is not None
    return keyword in text
