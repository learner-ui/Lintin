from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from sqlite3 import Row
from typing import Any

from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.download.manager import DownloadManager, DownloadResult
from podcast_news_lab.feeds.apple import AppleResolution, is_apple_url, resolve_apple_url
from podcast_news_lab.feeds.external import (
    external_source_kind,
    fetch_external_source,
    fetch_youtube,
    youtube_browser_payload,
)
from podcast_news_lab.feeds.rss import fetch_rss
from podcast_news_lab.feeds.youtube_description_store import YouTubeDescriptionStore
from podcast_news_lab.schemas import FeedResult


@dataclass(frozen=True)
class FetchOutcome:
    feed: FeedResult
    rows: list[Row]
    run_id: str
    snapshot_id: int
    downloads: list[DownloadResult]
    failures: list[str]


def resolve_source(url: str, config: AppConfig) -> tuple[str, AppleResolution | None]:
    if is_apple_url(url):
        apple = resolve_apple_url(url, timeout_seconds=min(config.download.timeout_seconds, 60))
        return apple.feed_url, apple
    if url.startswith(("http://", "https://")):
        return url, None
    raise ValueError("Only Apple Podcasts and public HTTP(S) RSS URLs are supported")


def ingest_metadata(
    url: str,
    limit: int,
    config: AppConfig,
    database: Database,
    *,
    follow_new: bool = True,
    record_import: bool = False,
    public_catalog: bool = False,
    import_request_id: str | None = None,
    user_initiated_import: bool = False,
    youtube_metadata: dict[str, Any] | None = None,
) -> tuple[FeedResult, list[Row], str, int]:
    """``youtube_metadata`` is a single video's details read by the user's browser, for a
    server that cannot reach YouTube; it replaces the yt-dlp lookup."""
    if user_initiated_import and (not record_import or not import_request_id):
        raise ValueError("user-initiated imports require record_import and an import request ID")
    request_origin = "user" if user_initiated_import else "system"
    source_kind = external_source_kind(url)
    if source_kind:
        if source_kind == "youtube" and youtube_metadata is not None:
            payload = youtube_browser_payload(url, youtube_metadata)
            feed = fetch_youtube(url, 1, extractor=lambda _url, _limit: payload)
        else:
            feed = fetch_external_source(
                url,
                limit,
                timeout_seconds=config.download.timeout_seconds,
            )
        podcast_id = database.upsert_podcast(feed.podcast)
        database.initialize_podcast_state(podcast_id, following=follow_new)
        episode_ids = database.upsert_episodes(
            podcast_id,
            feed.episodes,
            discovery_source=source_kind,
        )
        if source_kind == "youtube":
            YouTubeDescriptionStore(database).imported(episode_ids, time.time())
        if public_catalog:
            database.upsert_episodes(
                podcast_id,
                feed.episodes,
                corpus_slug="public",
                discovery_source=f"user-public-{source_kind}",
                processing_policy="on_demand",
            )
        for episode_id, episode in zip(episode_ids, feed.episodes, strict=True):
            database.upsert_episode_import_metadata(
                episode_id,
                source_type=source_kind,
                source_url=episode.episode_url or url,
                request_url=url if record_import else None,
                visibility="public" if public_catalog else "private",
                import_request_id=import_request_id if request_origin == "user" else None,
                request_origin=request_origin,
            )
        if public_catalog:
            _upsert_public_podcast_membership(database, podcast_id, f"user-public-{source_kind}")
        run_id, snapshot_id = database.create_snapshot(
            podcast_id,
            episode_ids,
            requested_count=feed.requested_count,
            available_count=feed.available_count,
        )
        return feed, database.episode_rows(episode_ids), run_id, snapshot_id
    feed_url, apple = resolve_source(url, config)
    feed = fetch_rss(
        feed_url,
        requested_count=limit,
        apple=apple,
        timeout_seconds=config.download.timeout_seconds,
    )
    podcast_id = database.upsert_podcast(feed.podcast)
    database.initialize_podcast_state(podcast_id, following=follow_new)
    episode_ids = database.upsert_episodes(podcast_id, feed.episodes)
    if public_catalog:
        database.upsert_episodes(
            podcast_id,
            feed.episodes,
            corpus_slug="public",
            discovery_source="user-public-import",
            processing_policy="on_demand",
        )
        _upsert_public_podcast_membership(database, podcast_id, "user-public-import")
    if record_import:
        import_type = "apple" if is_apple_url(url) else "rss"
        for episode_id, episode in zip(episode_ids, feed.episodes, strict=True):
            database.upsert_episode_import_metadata(
                episode_id,
                source_type=import_type,
                source_url=episode.episode_url or feed_url,
                request_url=url,
                visibility="public" if public_catalog else "private",
                import_request_id=import_request_id if request_origin == "user" else None,
                request_origin=request_origin,
            )
    run_id, snapshot_id = database.create_snapshot(
        podcast_id,
        episode_ids,
        requested_count=feed.requested_count,
        available_count=feed.available_count,
    )
    return feed, database.episode_rows(episode_ids), run_id, snapshot_id


def _upsert_public_podcast_membership(
    database: Database,
    podcast_id: int,
    discovery_source: str,
) -> None:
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
            (podcast_id, discovery_source, timestamp, timestamp),
        )


def fetch_corpus(
    url: str,
    limit: int,
    config: AppConfig,
    database: Database,
    logger: logging.Logger,
    *,
    dry_run: bool = False,
) -> FetchOutcome:
    feed, rows, run_id, snapshot_id = ingest_metadata(url, limit, config, database)
    manager = DownloadManager(database, config.storage.root, config.download, logger)
    if dry_run:
        return FetchOutcome(feed, rows, run_id, snapshot_id, [], [])
    downloads, failures = manager.download_many(rows)
    return FetchOutcome(feed, rows, run_id, snapshot_id, downloads, failures)
