"""Xiaoyuzhou popularity from the public xyzrank.com community ranking (ADR 0002).

xyzrank.com ranks Chinese podcasts and episodes from Xiaoyuzhou public data. Its robots.txt
allows collection for search and reference (``Content-Signal: search=yes, ai-train=no``);
we read two lists every six hours with an honest User-Agent and then read each show through
the existing Xiaoyuzhou public-page parser. Metadata only: no media, no login, no app APIs.
Ximalaya is deliberately absent: its ranking API only answers its own signed web client.
A show already in the public catalog through its RSS feed is ranked on that record; a page
record is created only for shows the catalog does not have yet. A show page lists episodes as
flattened text, so each page-record episode's own page is read once for its full Shownotes.
"""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.podcast_identity import normalize_text
from podcast_news_lab.discovery.podcast_identity_store import PodcastIdentityStore
from podcast_news_lab.discovery.popularity_store import PodcastPopularityStore
from podcast_news_lab.discovery.providers import XYZRANK_PROVIDER
from podcast_news_lab.discovery.snapshot_store import (
    PodcastRankingEntry,
    PodcastRankingFailure,
    SQLiteDiscoverySnapshotStore,
)
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.episodes.shownotes_sync import store_xiaoyuzhou_episode_pages
from podcast_news_lab.feeds.external import fetch_xiaoyuzhou
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore

XYZRANK_SCOPE = "xyz"
API = "https://xyzrank.com/api"
USER_AGENT = "podcast-news-lab/0.1 (+personal podcast workbench)"
PODCAST_URL = re.compile(r"https://www\.xiaoyuzhoufm\.com/podcast/[0-9a-f]{24}")
EPISODE_URL = re.compile(r"https://www\.xiaoyuzhoufm\.com/episode/([0-9a-f]{24})")
LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class XyzPodcast:
    rank: int
    name: str
    genre: str | None
    podcast_url: str
    avg_play_count: float | None


@dataclass(frozen=True)
class XyzEpisode:
    rank: int
    title: str
    episode_url: str
    episode_key: str
    play_count: float | None


def fetch_rank_page(
    kind: str, offset: int, limit: int, *, transport: httpx.BaseTransport | None = None
):
    with httpx.Client(
        timeout=20, headers={"User-Agent": USER_AGENT}, transport=transport, trust_env=False
    ) as client:
        response = client.get(f"{API}/{kind}", params={"offset": offset, "limit": limit})
        response.raise_for_status()
        items = response.json().get("items")
    if not isinstance(items, list):
        raise ValueError(f"xyzrank {kind} response has no items")
    return items


def fetch_rank_items(kind: str, limit: int, *, transport: httpx.BaseTransport | None = None):
    return fetch_rank_page(kind, 0, limit, transport=transport)


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) else None


def parse_podcasts(items: list[dict[str, Any]]) -> list[XyzPodcast]:
    podcasts = []
    for position, item in enumerate(items, start=1):
        match = PODCAST_URL.search(str(item.get("links") or ""))
        name = str(item.get("name") or "").strip()
        if not match or not name:
            continue
        genre = str(item.get("primaryGenreName") or "").strip() or None
        rank = item.get("rank") if isinstance(item.get("rank"), int) else position
        podcasts.append(
            XyzPodcast(rank, name, genre, match.group(0), _number(item.get("avgPlayCount")))
        )
    return podcasts


def parse_episodes(items: list[dict[str, Any]]) -> list[XyzEpisode]:
    episodes = []
    for position, item in enumerate(items, start=1):
        match = EPISODE_URL.fullmatch(str(item.get("link") or "").strip())
        if not match:
            continue
        rank = item.get("rank") if isinstance(item.get("rank"), int) else position
        episodes.append(
            XyzEpisode(
                rank=rank,
                title=str(item.get("title") or ""),
                episode_url=match.group(0),
                episode_key=f"xiaoyuzhou:{match.group(1)}",
                play_count=_number(item.get("playCount")),
            )
        )
    return episodes


# Search popularity -------------------------------------------------------------------------
# The whole podcast list (about 8,000 shows with average play counts) is read once a day, 100
# rows per request, and stored only after a complete pass. It only orders equally relevant
# search results (``search_popularity``): nothing is imported and no show page is read.

POPULARITY_PAGE_SIZE = 100
POPULARITY_MAX_PAGES = 150


def parse_popularity(
    items: list[dict[str, Any]], offset: int
) -> list[tuple[str, str, str, str | None, int, float | None]]:
    rows = []
    for position, item in enumerate(items, start=offset + 1):
        external_id = str(item.get("id") or "").strip()
        name = str(item.get("name") or "").strip()
        if not external_id or not name or not normalize_text(name):
            continue
        rank = item.get("rank") if isinstance(item.get("rank"), int) else position
        plays = item.get("avgPlayCount")
        rows.append(
            (
                external_id,
                name,
                normalize_text(name),
                str(item.get("authorsText") or "").strip() or None,
                rank,
                float(plays) if isinstance(plays, int | float) else None,
            )
        )
    return rows


def sync_xyzrank_popularity(
    database: Database,
    *,
    fetch_page: Callable[[str, int, int], list[dict[str, Any]]] = fetch_rank_page,
    pause: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    rows: list[tuple[str, str, str, str | None, int, float | None]] = []
    for page in range(POPULARITY_MAX_PAGES):
        items = fetch_page("podcasts", page * POPULARITY_PAGE_SIZE, POPULARITY_PAGE_SIZE)
        rows.extend(parse_popularity(items, page * POPULARITY_PAGE_SIZE))
        if len(items) < POPULARITY_PAGE_SIZE:
            break
        pause(0.5)
    else:
        raise RuntimeError(
            f"xyzrank popularity list did not end within {POPULARITY_MAX_PAGES} pages"
        )
    if not rows:
        raise RuntimeError("xyzrank popularity list is empty")
    PodcastPopularityStore(database).replace(
        XYZRANK_PROVIDER, rows, fetched_at=datetime.now(UTC).isoformat()
    )
    return {"provider": XYZRANK_PROVIDER, "podcasts": len(rows)}


def _public_episode(database: Database, episode_key: str) -> int | None:
    with database.connect() as connection:
        row = connection.execute(
            """
            SELECT episode.id FROM episodes episode
            JOIN corpus_episode_memberships membership ON membership.episode_id=episode.id
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id AND corpus.slug='public'
            WHERE episode.episode_key=?
            """,
            (episode_key,),
        ).fetchone()
    return int(row[0]) if row else None


def sync_xyzrank(
    database: Database,
    *,
    podcast_limit: int = 50,
    episode_limit: int = 30,
    episodes_per_podcast: int = 8,
    shownotes_budget: int = 150,
    fetch_items: Callable[[str, int], list[dict[str, Any]]] = fetch_rank_items,
    fetch_page: Callable[[str, int], Any] = fetch_xiaoyuzhou,
    pause: Callable[[float], None] = time.sleep,
) -> dict[str, Any]:
    public_store = SQLitePublicCorpusStore(database)
    snapshots = SQLiteDiscoverySnapshotStore(database)
    identities = PodcastIdentityStore(database)
    now = datetime.now(UTC)
    expires = (now + timedelta(hours=6)).isoformat()

    podcast_rankings: list[PodcastRankingEntry] = []
    podcast_failures: list[PodcastRankingFailure] = []
    for item in parse_podcasts(fetch_items("podcasts", podcast_limit)):
        try:
            page = fetch_page(item.podcast_url, episodes_per_podcast)
            podcast_id = identities.existing_feed_record(
                page.podcast.title, page.podcast.author, [ep.title for ep in page.episodes]
            )
            if podcast_id is None:
                podcast_id = public_store.sync_catalog(
                    page,
                    discovery_source="xyzrank-top",
                    processing_policy="metadata_only",
                ).podcast_id
            podcast_rankings.append(
                PodcastRankingEntry(
                    position=item.rank,
                    podcast_id=podcast_id,
                    external_id=item.podcast_url,
                    categories=(item.genre,) if item.genre else (),
                    provider_score=item.avg_play_count,
                )
            )
        except Exception as exc:  # noqa: BLE001 - one unreadable show must not drop the chart
            LOGGER.warning("小宇宙榜单播客同步失败 %s: %s", item.name, exc)
            podcast_failures.append(PodcastRankingFailure(item.podcast_url, item.name, str(exc)))
        pause(0.5)
    if podcast_rankings:
        snapshots.replace_popular_podcast_snapshot(
            provider=XYZRANK_PROVIDER,
            storefront=XYZRANK_SCOPE,
            source_url=f"{API}/podcasts",
            fetched_at=now.isoformat(),
            expires_at=expires,
            entries=tuple(podcast_rankings),
            failures=tuple(podcast_failures),
        )

    episode_rows: list[tuple[int, int, str, float | None]] = []
    episode_failures: list[str] = []
    for item in parse_episodes(fetch_items("episodes", episode_limit)):
        episode_id = _public_episode(database, item.episode_key)
        if episode_id is None:
            try:
                page = fetch_page(item.episode_url, 1)
                show = identities.existing_feed_record(
                    page.podcast.title, page.podcast.author, [ep.title for ep in page.episodes]
                )
                if show is not None and page.episodes:
                    episode_id = identities.episode_by_title(show, page.episodes[0].title)
                if episode_id is None:
                    public_store.sync_catalog(
                        page,
                        discovery_source="xyzrank-hot-episode",
                        processing_policy="metadata_only",
                    )
                    episode_id = _public_episode(database, item.episode_key)
            except Exception as exc:  # noqa: BLE001
                episode_failures.append(f"{item.title}: {exc}"[:300])
            pause(0.5)
        if episode_id is not None:
            episode_rows.append((item.rank, episode_id, item.episode_url, item.play_count))
    if episode_rows:
        snapshots.record_popular_episode_snapshot(
            provider=XYZRANK_PROVIDER,
            scope=XYZRANK_SCOPE,
            source_url=f"{API}/episodes",
            query_json=json.dumps({"list": "episodes", "limit": episode_limit}),
            fetched_at=now.isoformat(),
            expires_at=expires,
            rankings=tuple(episode_rows),
            source_query="xyzrank:episodes",
            failures=tuple(episode_failures),
        )
    if not podcast_rankings and not episode_rows:
        raise RuntimeError("xyzrank produced no usable Xiaoyuzhou shows or episodes")
    shownotes = store_xiaoyuzhou_episode_pages(
        EpisodeShownotesStore(database),
        fetch=lambda url, limit, timeout_seconds=30: fetch_page(url, limit),
        pause=pause,
        budget=shownotes_budget,
    )
    return {
        "podcasts": len(podcast_rankings),
        "podcast_failures": len(podcast_failures),
        "episodes": len(episode_rows),
        "episode_failures": len(episode_failures),
        "shownotes": shownotes,
        "metadata_only": True,
    }
