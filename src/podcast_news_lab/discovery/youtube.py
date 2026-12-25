from __future__ import annotations

import hashlib
import json
from collections import defaultdict, deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.discovery.providers import YOUTUBE_DISCOVERY_PROVIDER  # noqa: E402,F401
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord

UNKNOWN_YOUTUBE_PUBLISHED_AT = datetime(1970, 1, 1, tzinfo=UTC)


class YouTubeDiscoveryError(RuntimeError):
    pass


YouTubeSearchExtractor = Callable[[str, int], dict[str, Any]]


@dataclass(frozen=True)
class YouTubeEpisodeRanking:
    episode_id: int
    external_id: str
    source_query: str
    source_position: int
    provider_score: float | None


@dataclass(frozen=True)
class YouTubeDiscoveryFailure:
    query: str
    error: str


@dataclass(frozen=True)
class YouTubeDiscoveryOutcome:
    snapshot_id: int
    episode_ids: tuple[int, ...]
    queries: tuple[str, ...]
    failures: tuple[YouTubeDiscoveryFailure, ...]


def _default_search_extractor(query: str, limit: int) -> dict[str, Any]:
    try:
        import yt_dlp
    except ImportError as exc:  # pragma: no cover - dependency guard
        raise YouTubeDiscoveryError("YouTube discovery requires yt-dlp") from exc
    options = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": "in_playlist",
        "playlistend": limit,
        "noplaylist": True,
        "socket_timeout": 20,
        "retries": 2,
        "extractor_retries": 2,
    }
    try:
        with yt_dlp.YoutubeDL(options) as client:
            payload = client.extract_info(f"ytsearch{limit}:{query}", download=False)
            entries = payload.get("entries") if isinstance(payload, dict) else None
            if isinstance(entries, list):
                for index, item in enumerate(entries[:limit]):
                    if not isinstance(item, dict) or _has_published_at(item):
                        continue
                    video_id = str(item.get("id") or "").strip()
                    video_url = str(item.get("webpage_url") or item.get("url") or "").strip()
                    if not video_url.startswith("http") and video_id:
                        video_url = f"https://www.youtube.com/watch?v={video_id}"
                    if not video_url.startswith("http"):
                        continue
                    try:
                        detail = client.extract_info(video_url, download=False)
                    except yt_dlp.utils.DownloadError:
                        continue
                    if isinstance(detail, dict):
                        entries[index] = {**item, **detail}
    except yt_dlp.utils.DownloadError as exc:
        raise YouTubeDiscoveryError(f"YouTube search failed: {exc}") from exc
    if not isinstance(payload, dict):
        raise YouTubeDiscoveryError("YouTube returned no readable search metadata")
    return payload


def _has_published_at(payload: dict[str, Any]) -> bool:
    return any(
        payload.get(key) not in (None, "")
        for key in ("timestamp", "release_timestamp", "upload_date")
    )


def _published(value: Any) -> datetime:
    if isinstance(value, (int, float)):
        return datetime.fromtimestamp(float(value), tz=UTC)
    if isinstance(value, str) and value.strip():
        clean = value.strip()
        try:
            if len(clean) == 8 and clean.isdigit():
                return datetime.strptime(clean, "%Y%m%d").replace(tzinfo=UTC)
            parsed = datetime.fromisoformat(clean.replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)
        except ValueError:
            pass
    # Flat yt-dlp search results often omit the upload date. Treating the
    # discovery time as publication time makes years-old videos look newly
    # processed, so unknown dates sort out of Latest until detail enrichment.
    return UNKNOWN_YOUTUBE_PUBLISHED_AT


def _thumbnail(payload: dict[str, Any]) -> str | None:
    thumbnails = payload.get("thumbnails")
    if isinstance(thumbnails, list):
        for item in reversed(thumbnails):
            if isinstance(item, dict) and str(item.get("url") or "").startswith("http"):
                return str(item["url"])
    thumbnail = str(payload.get("thumbnail") or "")
    return thumbnail if thumbnail.startswith("http") else None


def _stable_hash(*values: object) -> str:
    return hashlib.sha256(
        json.dumps(values, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def _channel_url(item: dict[str, Any]) -> str:
    supplied = str(item.get("channel_url") or item.get("uploader_url") or "").strip()
    if supplied.startswith("https://"):
        return supplied
    channel_id = str(item.get("channel_id") or item.get("uploader_id") or "").strip()
    if channel_id:
        return f"https://www.youtube.com/channel/{channel_id}"
    video_id = str(item.get("id") or "").strip()
    return f"https://www.youtube.com/watch?v={video_id}"


def _ingest_search_item(
    database: Database,
    item: dict[str, Any],
    *,
    query: str,
    query_position: int,
) -> YouTubeEpisodeRanking | None:
    video_id = str(item.get("id") or "").strip()
    title = str(item.get("title") or "").strip()
    if not video_id or not title:
        return None
    channel = str(item.get("channel") or item.get("uploader") or "YouTube").strip()
    channel_url = _channel_url(item)
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title=channel,
            author=channel,
            description=None,
            image_url=None,  # A search video's poster is not the channel avatar.
            feed_url=channel_url,
            resolved_at=datetime.now(UTC),
            raw_lookup_json=json.dumps(
                {
                    "provider": YOUTUBE_DISCOVERY_PROVIDER,
                    "source_query": query,
                    "channel_id": item.get("channel_id") or item.get("uploader_id"),
                },
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        ),
        partial_metadata=True,
    )
    published_at = _published(
        item.get("timestamp") or item.get("release_timestamp") or item.get("upload_date")
    )
    video_url = f"https://www.youtube.com/watch?v={video_id}"
    episode_id = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                image_url=_thumbnail(item),
                guid=f"youtube:{video_id}",
                episode_key=f"youtube:{video_id}",
                title=title,
                published_at=published_at,
                description=str(item.get("description") or ""),
                duration_seconds=(
                    float(item["duration"])
                    if isinstance(item.get("duration"), (int, float))
                    else None
                ),
                enclosure_url=video_url,
                enclosure_type="video/youtube",
                episode_url=video_url,
                rss_item_hash=_stable_hash(video_id, title, published_at.isoformat()),
            )
        ],
        corpus_slug="public",
        discovery_source=YOUTUBE_DISCOVERY_PROVIDER,
        processing_policy="metadata_only",
        description_is_partial=True,
    )[0]
    database.upsert_episode_import_metadata(
        episode_id,
        source_type="youtube",
        source_url=video_url,
        image_url=_thumbnail(item),
    )
    timestamp = now_iso()
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) SELECT id, ?, ?, ?, ? FROM search_corpora WHERE slug='public'
            ON CONFLICT(corpus_id, podcast_id) DO UPDATE SET
                discovery_source=excluded.discovery_source,
                last_seen_at=excluded.last_seen_at
            """,
            (podcast_id, YOUTUBE_DISCOVERY_PROVIDER, timestamp, timestamp),
        )
    score = item.get("view_count")
    return YouTubeEpisodeRanking(
        episode_id=episode_id,
        external_id=video_id,
        source_query=query,
        source_position=query_position,
        provider_score=float(score) if isinstance(score, (int, float)) else None,
    )


def sync_youtube_discovery(
    database: Database,
    *,
    queries: tuple[str, ...],
    scope: str = "global",
    results_per_query: int = 8,
    limit: int = 48,
    extractor: YouTubeSearchExtractor = _default_search_extractor,
) -> YouTubeDiscoveryOutcome:
    normalized_queries = tuple(
        dict.fromkeys(" ".join(query.split()) for query in queries if query.strip())
    )
    if not normalized_queries:
        raise ValueError("at least one YouTube discovery query is required")
    candidates: dict[str, deque[YouTubeEpisodeRanking]] = defaultdict(deque)
    failures: list[YouTubeDiscoveryFailure] = []
    for query in normalized_queries:
        try:
            payload = extractor(query, results_per_query)
            entries = payload.get("entries")
            if not isinstance(entries, list):
                entries = [payload]
            for position, item in enumerate(entries[:results_per_query], start=1):
                if not isinstance(item, dict):
                    continue
                ranking = _ingest_search_item(
                    database,
                    item,
                    query=query,
                    query_position=position,
                )
                if ranking is not None:
                    candidates[query].append(ranking)
        except Exception as exc:  # noqa: BLE001 - one query must not erase other sources
            failures.append(YouTubeDiscoveryFailure(query=query, error=str(exc)[:1000]))

    selected: list[YouTubeEpisodeRanking] = []
    seen: set[int] = set()
    while candidates and len(selected) < limit:
        progressed = False
        for query in normalized_queries:
            queue = candidates.get(query)
            if not queue:
                candidates.pop(query, None)
                continue
            progressed = True
            candidate = queue.popleft()
            if candidate.episode_id in seen:
                continue
            seen.add(candidate.episode_id)
            selected.append(candidate)
            if len(selected) >= limit:
                break
        if not progressed:
            break

    fetched_at = now_iso()
    expires_at = (datetime.now(UTC) + timedelta(hours=6)).isoformat()
    status = "SUCCEEDED" if selected else "FAILED"
    with database.transaction() as connection:
        cursor = connection.execute(
            """
            INSERT INTO discovery_episode_snapshots(
                provider, scope, kind, source_url, query_json, status,
                fetched_at, expires_at, item_count, failure_count, error_message
            ) VALUES (?, ?, 'POPULAR_EPISODES', ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                YOUTUBE_DISCOVERY_PROVIDER,
                scope,
                "ytsearch:" + " | ".join(normalized_queries),
                json.dumps(normalized_queries, ensure_ascii=False),
                status,
                fetched_at,
                expires_at,
                len(selected),
                len(failures),
                "; ".join(f"{item.query}: {item.error}" for item in failures)[:2000] or None,
            ),
        )
        snapshot_id = int(cursor.lastrowid)
        connection.executemany(
            """
            INSERT INTO discovery_episode_rankings(
                snapshot_id, position, episode_id, external_id,
                source_query, source_position, provider_score
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    snapshot_id,
                    position,
                    item.episode_id,
                    item.external_id,
                    item.source_query,
                    item.source_position,
                    item.provider_score,
                )
                for position, item in enumerate(selected, start=1)
            ],
        )
    if not selected:
        raise YouTubeDiscoveryError("all YouTube discovery queries failed or returned no videos")
    return YouTubeDiscoveryOutcome(
        snapshot_id=snapshot_id,
        episode_ids=tuple(item.episode_id for item in selected),
        queries=normalized_queries,
        failures=tuple(failures),
    )
