"""Resolve Apple directory identities into the public metadata catalog."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from hashlib import sha256

import httpx
from dateutil import parser as date_parser

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.apple_directory import (
    AppleDirectoryClient,
    AppleDirectoryEpisode,
    AppleDirectoryError,
)
from podcast_news_lab.discovery.catalog_spam import is_spam_podcast
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.episodes.shownotes_sync import EpisodeShownotesSyncService
from podcast_news_lab.feeds.apple import AppleLookupError, AppleResolution, resolve_apple_url
from podcast_news_lab.feeds.external import external_source_kind, fetch_external_source
from podcast_news_lab.feeds.rss import RSSParseError, fetch_rss
from podcast_news_lab.library.catalog_feed_healer import CatalogFeedHealer, CatalogFeedHealError
from podcast_news_lab.schemas import EpisodeRecord, FeedResult
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore


def _is_directory_spam(apple: AppleResolution) -> bool:
    try:
        raw = json.loads(apple.raw_json or "{}")
    except json.JSONDecodeError:
        raw = {}
    count = raw.get("trackCount") if isinstance(raw, dict) else None
    return is_spam_podcast(apple.title, apple.author, count if isinstance(count, int) else None)


class AppleCatalogBadRequest(ValueError):
    """The requested directory identity is incomplete or inconsistent."""


class AppleCatalogUnavailable(RuntimeError):
    """Apple or the public RSS feed could not provide a usable catalog."""


@dataclass(frozen=True)
class AppleCatalogResolution:
    kind: str
    podcast_id: int
    episode_id: int | None
    episode_count: int

    def as_payload(self) -> dict[str, object]:
        return {
            "kind": self.kind,
            "podcast_id": self.podcast_id,
            "episode_id": self.episode_id,
            "episode_count": self.episode_count,
            "catalog_status": "CATALOGED",
        }


AppleResolver = Callable[[str, float], AppleResolution]
FeedFetcher = Callable[..., FeedResult]
EpisodeLookup = Callable[..., AppleDirectoryEpisode]


class AppleCatalogService:
    """Fetch complete metadata first, then publish only to the public corpus."""

    def __init__(
        self,
        database: Database,
        *,
        resolver: AppleResolver | None = None,
        feed_fetcher: FeedFetcher | None = None,
        external_fetcher: FeedFetcher | None = None,
        shownotes_sync: EpisodeShownotesSyncService | None = None,
        episode_lookup: EpisodeLookup | None = None,
        feed_healer: CatalogFeedHealer | None = None,
        metadata_limit: int = 500,
        timeout_seconds: float = 60,
    ) -> None:
        self.public_store = SQLitePublicCorpusStore(database)
        self.resolver = resolver or resolve_apple_url
        self.feed_fetcher = feed_fetcher or fetch_rss
        self.external_fetcher = external_fetcher or fetch_external_source
        self.shownotes_sync = shownotes_sync or EpisodeShownotesSyncService(
            EpisodeShownotesStore(database), max_candidates=20, timeout_seconds=timeout_seconds
        )
        self.episode_lookup = episode_lookup or AppleDirectoryClient().lookup_episode
        self.feed_healer = feed_healer
        self.metadata_limit = metadata_limit
        self.timeout_seconds = timeout_seconds

    def _effective_healer(self) -> CatalogFeedHealer | None:
        if self.feed_healer is not None:
            return self.feed_healer
        if self.feed_fetcher is fetch_rss and self.external_fetcher is fetch_external_source:
            return CatalogFeedHealer(
                self.public_store.database,
                apple_resolver=self.resolver,
                timeout_seconds=min(self.timeout_seconds, 30.0),
            )
        return None

    def refresh_existing(
        self,
        podcast_id: int,
        *,
        limit: int = 20,
    ) -> None:
        """Refresh one already-cataloged podcast into ``public`` only.

        This path deliberately bypasses the user import pipeline.  It is used
        by the Podcast Detail "Pull Latest" action and therefore must not
        create library membership, import provenance, or user state.
        """
        with self.public_store.database.connect() as connection:
            row = connection.execute(
                """
                SELECT feed_url, apple_collection_id, title, author, raw_lookup_json
                FROM podcasts WHERE id=?
                """,
                (podcast_id,),
            ).fetchone()
        if row is None:
            raise AppleCatalogBadRequest("podcast not found")
        feed_url = str(row["feed_url"] or "").strip()
        if not feed_url.startswith(("http://", "https://")):
            raise AppleCatalogBadRequest("podcast has no refreshable public feed")
        collection_id = str(row["apple_collection_id"] or "").strip()
        apple = (
            AppleResolution(
                collection_id=collection_id,
                feed_url=feed_url,
                title=str(row["title"] or ""),
                author=str(row["author"]) if row["author"] else None,
                resolved_at=datetime.now(UTC),
                raw_json=str(row["raw_lookup_json"] or "{}"),
            )
            if collection_id
            else None
        )
        count = max(1, min(limit, self.metadata_limit))
        live_shownotes_url: str | None = feed_url
        try:
            try:
                if external_source_kind(feed_url):
                    feed = self.external_fetcher(
                        feed_url, limit=count, timeout_seconds=self.timeout_seconds
                    )
                else:
                    feed = self.feed_fetcher(
                        feed_url,
                        requested_count=count,
                        apple=apple,
                        timeout_seconds=self.timeout_seconds,
                    )
                if not feed.episodes:
                    raise AppleCatalogUnavailable(
                        "来源暂未返回可用节目，已有内容已保留，请稍后重试"
                    )
                # Refresh the selected identity, including after RSS redirects or
                # YouTube URL canonicalization. Never create a second podcast here.
                feed = feed.model_copy(
                    update={
                        "podcast": feed.podcast.model_copy(
                            update={
                                "feed_url": feed_url,
                                "apple_collection_id": collection_id or None,
                            }
                        )
                    }
                )
            except AppleCatalogUnavailable:
                raise
            except (RSSParseError, httpx.HTTPError, ValueError, RuntimeError) as primary_exc:
                healer = self._effective_healer()
                if healer is None:
                    raise
                try:
                    healed = healer.heal(podcast_id=podcast_id, limit=count)
                except CatalogFeedHealError as heal_exc:
                    if isinstance(primary_exc, (RSSParseError, httpx.HTTPError)):
                        raise AppleCatalogUnavailable(str(heal_exc)) from primary_exc
                    raise
                feed = healer.apply_identity_updates(podcast_id, healed)
                live_shownotes_url = healed.live_shownotes_feed_url

            catalog = self.public_store.sync_catalog(
                feed,
                discovery_source="podcast-detail-refresh",
                processing_policy="metadata_only",
            )
            # Same enrichment as CLI imports: list responses can omit all rich
            # Shownotes. Skip re-probing a dead primary feed when self-healing
            # recovered episodes via Xiaoyuzhou/Apple directory.
            if live_shownotes_url is not None:
                self.shownotes_sync.sync(
                    podcast_id=catalog.podcast_id,
                    episode_ids=catalog.episode_ids,
                    primary_feed_url=live_shownotes_url,
                )
        except AppleCatalogBadRequest:
            raise
        except (RSSParseError, httpx.HTTPError, ValueError, RuntimeError) as exc:
            raise AppleCatalogUnavailable(str(exc)) from exc

    def resolve(
        self,
        *,
        kind: str,
        collection_id: str,
        track_id: str | None,
        country: str = "cn",
    ) -> AppleCatalogResolution:
        if kind not in {"podcast", "episode"}:
            raise AppleCatalogBadRequest("unsupported catalog result kind")
        if kind == "podcast" and track_id is not None:
            raise AppleCatalogBadRequest("podcast resolution does not accept a track ID")
        if kind == "episode" and not track_id:
            raise AppleCatalogBadRequest("episode resolution requires a track ID")
        existing = self._existing_public_resolution(
            kind=kind,
            collection_id=collection_id,
            track_id=track_id,
        )
        if existing is not None:
            return existing
        try:
            apple = self.resolver(collection_id, min(self.timeout_seconds, 60))
            if apple.collection_id != collection_id:
                raise AppleCatalogBadRequest("Apple collection identity did not match")
            if _is_directory_spam(apple):
                # Search already hides these; an old link must not write one into the catalog.
                raise AppleCatalogBadRequest("this directory entry is an advert, not a podcast")
            feed = self.feed_fetcher(
                apple.feed_url,
                requested_count=min(20, self.metadata_limit),
                apple=apple,
                timeout_seconds=self.timeout_seconds,
            )
            target = None
            if kind == "episode":
                target = self.episode_lookup(
                    track_id=track_id,
                    collection_id=collection_id,
                    country=country,
                )
                feed, target_key = self._include_target_episode(feed, target)
            else:
                target_key = None
        except AppleCatalogBadRequest:
            raise
        except (
            AppleLookupError,
            AppleDirectoryError,
            RSSParseError,
            httpx.HTTPError,
            ValueError,
            RuntimeError,
        ) as exc:
            raise AppleCatalogUnavailable(str(exc)) from exc

        catalog = self.public_store.sync_catalog(
            feed,
            discovery_source="apple-search-open",
            processing_policy="metadata_only",
        )
        episode_id = None
        if target_key is not None:
            episode_id = next(
                (
                    episode_id
                    for episode, episode_id in zip(feed.episodes, catalog.episode_ids, strict=True)
                    if episode.episode_key == target_key
                ),
                None,
            )
            if episode_id is None:
                raise AppleCatalogUnavailable("resolved episode was not published to the catalog")
        return AppleCatalogResolution(
            kind=kind,
            podcast_id=catalog.podcast_id,
            episode_id=episode_id,
            episode_count=len(catalog.episode_ids),
        )

    def _existing_public_resolution(
        self,
        *,
        kind: str,
        collection_id: str,
        track_id: str | None,
    ) -> AppleCatalogResolution | None:
        with self.public_store.database.connect() as connection:
            podcast_row = connection.execute(
                """
                SELECT p.id, p.title, p.author, p.raw_lookup_json,
                       COUNT(DISTINCT m.episode_id) AS public_count
                FROM podcasts p
                JOIN episodes e ON e.podcast_id=p.id
                JOIN corpus_episode_memberships m ON m.episode_id=e.id
                JOIN search_corpora c ON c.id=m.corpus_id AND c.slug='public'
                WHERE p.apple_collection_id=?
                  AND NOT EXISTS (
                      SELECT 1 FROM episode_import_metadata im
                      WHERE im.episode_id=e.id AND im.visibility='private'
                  )
                GROUP BY p.id
                LIMIT 1
                """,
                (collection_id,),
            ).fetchone()
            if podcast_row is None or int(podcast_row["public_count"] or 0) <= 0:
                return None
            try:
                raw_meta = json.loads(str(podcast_row["raw_lookup_json"] or "{}"))
            except json.JSONDecodeError:
                raw_meta = {}
            track_count = raw_meta.get("trackCount") if isinstance(raw_meta, dict) else None
            if is_spam_podcast(
                str(podcast_row["title"] or ""),
                str(podcast_row["author"]) if podcast_row["author"] else None,
                track_count if isinstance(track_count, int) else None,
            ):
                return None
            podcast_id = int(podcast_row["id"])
            episode_count = int(podcast_row["public_count"])
            if kind == "podcast":
                return AppleCatalogResolution(
                    kind="podcast",
                    podcast_id=podcast_id,
                    episode_id=None,
                    episode_count=episode_count,
                )
            apple_key = f"apple:{track_id}"
            episode_row = connection.execute(
                """
                SELECT e.id, e.enclosure_url
                FROM episodes e
                JOIN corpus_episode_memberships m ON m.episode_id=e.id
                JOIN search_corpora c ON c.id=m.corpus_id AND c.slug='public'
                WHERE e.podcast_id=?
                  AND (
                      e.episode_key=?
                      OR e.guid=?
                      OR (
                          e.episode_url IS NOT NULL
                          AND (
                              e.episode_url LIKE ?
                              OR e.episode_url LIKE ?
                              OR e.episode_url LIKE ?
                              OR e.episode_url LIKE ?
                          )
                      )
                  )
                  AND NOT EXISTS (
                      SELECT 1 FROM episode_import_metadata im
                      WHERE im.episode_id=e.id AND im.visibility='private'
                  )
                ORDER BY e.published_at DESC, e.id DESC
                LIMIT 1
                """,
                (
                    podcast_id,
                    apple_key,
                    apple_key,
                    f"%?i={track_id}",
                    f"%&i={track_id}",
                    f"%?i={track_id}&%",
                    f"%&i={track_id}&%",
                ),
            ).fetchone()
            if episode_row is None:
                return None
            enclosure = str(episode_row["enclosure_url"] or "").strip().lower()
            if not enclosure.startswith(("http://", "https://")):
                return None
            return AppleCatalogResolution(
                kind="episode",
                podcast_id=podcast_id,
                episode_id=int(episode_row["id"]),
                episode_count=episode_count,
            )

    @staticmethod
    def _include_target_episode(
        feed: FeedResult,
        target: AppleDirectoryEpisode,
    ) -> tuple[FeedResult, str]:
        """Match an Apple track to RSS, or append a validated metadata record."""

        def normalize(value: str | None) -> str:
            return " ".join((value or "").split()).casefold()

        target_enclosure = normalize(target.enclosure_url)
        target_title = normalize(target.title)
        matches = [
            episode
            for episode in feed.episodes
            if (target_enclosure and normalize(episode.enclosure_url) == target_enclosure)
            or (target_title and normalize(episode.title) == target_title)
        ]
        if len(matches) == 1:
            return feed, matches[0].episode_key
        if not target.enclosure_url:
            raise AppleCatalogUnavailable("Apple episode has no public enclosure URL")
        if not target.published_at:
            raise AppleCatalogUnavailable("Apple episode has no publication date")
        try:
            published_at = date_parser.parse(target.published_at)
        except (TypeError, ValueError, OverflowError) as exc:
            raise AppleCatalogUnavailable("Apple episode has an invalid publication date") from exc
        if published_at.tzinfo is None:
            published_at = published_at.replace(tzinfo=UTC)
        episode_key = f"apple:{target.track_id}"
        synthetic = EpisodeRecord(
            image_url=target.image_url,
            guid=episode_key,
            episode_key=episode_key,
            title=target.title,
            published_at=published_at,
            description=target.description or "",
            duration_seconds=target.duration_seconds,
            enclosure_url=target.enclosure_url,
            enclosure_type="audio/mpeg",
            episode_url=target.apple_url,
            rss_item_hash=sha256(
                json.dumps(
                    {
                        "track_id": target.track_id,
                        "collection_id": target.collection_id,
                        "title": target.title,
                        "enclosure_url": target.enclosure_url,
                    },
                    ensure_ascii=False,
                    sort_keys=True,
                ).encode("utf-8")
            ).hexdigest(),
        )
        episodes = [*feed.episodes, synthetic]
        episodes.sort(key=lambda item: item.published_at, reverse=True)
        return (
            FeedResult(
                podcast=feed.podcast,
                episodes=episodes,
                requested_count=max(feed.requested_count, len(episodes)),
                available_count=max(feed.available_count, len(episodes)),
            ),
            episode_key,
        )


__all__ = [
    "AppleCatalogBadRequest",
    "AppleCatalogResolution",
    "AppleCatalogService",
    "AppleCatalogUnavailable",
]
