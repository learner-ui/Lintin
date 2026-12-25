"""Three-tier automatic self-healing for broken, migrated, or blocked podcast feeds."""

from __future__ import annotations

import hashlib
import ipaddress
import json
import re
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx
from dateutil import parser as date_parser

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.catalog_spam import is_spam_episode, is_spam_podcast
from podcast_news_lab.feeds.apple import APPLE_LOOKUP_URL, AppleResolution, resolve_apple_url
from podcast_news_lab.feeds.external import fetch_xiaoyuzhou
from podcast_news_lab.feeds.rss import canonical_url, fetch_rss, parse_rss_bytes
from podcast_news_lab.library.feed_preview_service import validate_preview_url
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord

APPLE_SEARCH_URL = "https://itunes.apple.com/search"
_XYZ_PODCAST_RE = re.compile(
    r"(?:xiaoyuzhoufm\.com/podcast/|dts-api\.xiaoyuzhoufm\.com/track/|media\.xyzcdn\.net/)"
    r"([0-9a-f]{24})(?:$|[/?#])"
)
_XYZ_EPISODE_RE = re.compile(
    r"(?:xiaoyuzhoufm\.com/episode/|dts-api\.xiaoyuzhoufm\.com/track/[0-9a-f]{24}/)"
    r"([0-9a-f]{24})(?:$|[/?#])"
)


class CatalogFeedHealError(RuntimeError):
    """All configured self-healing channels failed to recover a usable feed."""


@dataclass(frozen=True)
class HealedCatalogFeed:
    feed: FeedResult
    strategy: str
    updated_feed_url: str | None = None
    discovered_collection_id: str | None = None
    live_shownotes_feed_url: str | None = None


def _norm_identity(value: str | None) -> str:
    return "".join(ch.casefold() for ch in str(value or "") if ch.isalnum())


def _audio_asset_tail(url: str | None) -> str | None:
    if not url:
        return None
    tail = urlsplit(str(url).strip()).path.rsplit("/", 1)[-1].strip().lower()
    return tail if len(tail) >= 16 and "." in tail else None


def _xyz_episode_id(*values: str | None) -> str | None:
    for raw in values:
        if not raw:
            continue
        text = str(raw).strip()
        stripped = text.removeprefix("xiaoyuzhou:").strip()
        if len(stripped) == 24 and all(c in "0123456789abcdef" for c in stripped):
            return stripped
        match = _XYZ_EPISODE_RE.search(text)
        if match:
            return match.group(1)
    return None


def reconcile_healed_episodes(
    existing_rows: Sequence[Any],
    candidates: Sequence[EpisodeRecord],
) -> list[EpisodeRecord]:
    """Align healed episode keys/GUIDs with existing podcast episodes to prevent duplicates."""
    by_key: dict[str, Any] = {}
    by_guid: dict[str, Any] = {}
    by_xyz_eid: dict[str, Any] = {}
    by_audio_tail: dict[str, Any] = {}
    by_canonical_audio: dict[str, Any] = {}
    by_title_day: dict[tuple[str, str], Any] = {}

    for row in existing_rows:
        ekey = str(row["episode_key"] or "").strip()
        guid = str(row["guid"] or "").strip()
        enc_url = str(row["enclosure_url"] or "").strip()
        ep_url = str(row["episode_url"] or "").strip()
        title_norm = _norm_identity(row["title"])
        pub_day = str(row["published_at"] or "")[:10]
        if ekey:
            by_key.setdefault(ekey, row)
        for token in (guid, guid.removeprefix("xiaoyuzhou:"), guid.removeprefix("apple:")):
            if token:
                by_guid.setdefault(token, row)
        eid = _xyz_episode_id(ekey, guid, ep_url, enc_url)
        if eid:
            by_xyz_eid.setdefault(eid, row)
        tail = _audio_asset_tail(enc_url)
        if tail:
            by_audio_tail.setdefault(tail, row)
        if enc_url.startswith(("http://", "https://")):
            by_canonical_audio.setdefault(canonical_url(enc_url), row)
        if title_norm and len(pub_day) == 10:
            by_title_day.setdefault((title_norm, pub_day), row)

    reconciled: list[EpisodeRecord] = []
    seen_keys: set[str] = set()
    for ep in candidates:
        matched = by_key.get(ep.episode_key)
        if matched is None and ep.guid:
            matched = (
                by_guid.get(ep.guid)
                or by_guid.get(ep.guid.removeprefix("xiaoyuzhou:"))
                or by_guid.get(ep.guid.removeprefix("apple:"))
            )
        if matched is None:
            eid = _xyz_episode_id(ep.episode_key, ep.guid, ep.episode_url, ep.enclosure_url)
            if eid:
                matched = by_xyz_eid.get(eid)
        if matched is None:
            tail = _audio_asset_tail(ep.enclosure_url)
            if tail:
                matched = by_audio_tail.get(tail)
        if matched is None and ep.enclosure_url.startswith(("http://", "https://")):
            matched = by_canonical_audio.get(canonical_url(ep.enclosure_url))
        if matched is None:
            pub_day = ep.published_at.isoformat()[:10]
            matched = by_title_day.get((_norm_identity(ep.title), pub_day))

        if matched is not None:
            preserved_key = str(matched["episode_key"])
            preserved_guid = str(matched["guid"]) if matched["guid"] else ep.guid
            ep = ep.model_copy(update={"episode_key": preserved_key, "guid": preserved_guid})
        if ep.episode_key in seen_keys:
            continue
        seen_keys.add(ep.episode_key)
        reconciled.append(ep)
    return reconciled


_MAX_HEAL_FEED_BYTES = 16_000_000


def _validate_public_url_syntax_and_literal(url: str) -> None:
    parsed = urlsplit(url.strip())
    host = (parsed.hostname or "").strip().lower()
    if (
        parsed.scheme not in {"http", "https"}
        or not host
        or parsed.username
        or parsed.password
        or parsed.port not in {None, 80, 443}
        or host == "localhost"
        or host.endswith((".local", ".internal", ".localhost"))
    ):
        raise ValueError("Feed healing requires a public HTTP(S) URL without credentials")
    try:
        resolved = ipaddress.ip_address(host)
    except ValueError:
        return
    mapped = (
        ipaddress.IPv4Address(int(resolved) & 0xFFFFFFFF)
        if resolved.version == 6 and resolved in ipaddress.ip_network("::ffff:0:0:0/96")
        else resolved
    )
    if not mapped.is_global:
        raise ValueError("Feed healing rejects non-global IP literals")


def _fetch_public_rss_safely(
    feed_url: str,
    *,
    requested_count: int,
    apple: AppleResolution | None,
    timeout_seconds: float,
    url_validator: Callable[[str], None] = validate_preview_url,
) -> tuple[FeedResult, str]:
    deadline = time.monotonic() + max(timeout_seconds * 1.5, 15.0)
    url = feed_url
    with httpx.Client(timeout=timeout_seconds, follow_redirects=False, trust_env=False) as client:
        for _ in range(6):
            _validate_public_url_syntax_and_literal(url)
            url_validator(url)
            with client.stream(
                "GET",
                url,
                headers={"User-Agent": "podcast-news-lab/0.1 (+personal research)"},
            ) as response:
                if response.is_redirect:
                    url = urljoin(url, response.headers.get("location", ""))
                    continue
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > _MAX_HEAL_FEED_BYTES:
                        raise ValueError("RSS feed exceeds the 16 MB self-healing limit")
                    if time.monotonic() > deadline:
                        raise ValueError("RSS feed self-healing timed out")
                return parse_rss_bytes(bytes(data), url, requested_count, apple), url
    raise ValueError("RSS feed redirects too many times")


def _podcast_is_private_or_unshared(connection: Any, podcast_id: int) -> bool:
    row = connection.execute(
        """
        SELECT
            NOT EXISTS (
                SELECT 1 FROM corpus_episode_memberships cem
                JOIN episodes ep ON ep.id = cem.episode_id
                JOIN search_corpora sc ON sc.id = cem.corpus_id
                WHERE ep.podcast_id = ? AND sc.slug = 'public'
            )
            AND NOT EXISTS (
                SELECT 1 FROM corpus_podcast_memberships cpm
                JOIN search_corpora sc ON sc.id = cpm.corpus_id
                WHERE cpm.podcast_id = ? AND sc.slug = 'public'
            ) AS blocked
        """,
        (podcast_id, podcast_id),
    ).fetchone()
    return bool(row and row["blocked"])


class CatalogFeedHealer:
    """Recover episodes for broken RSS feeds via Xiaoyuzhou, Apple Lookup, or Apple episodes."""

    def __init__(
        self,
        database: Database,
        *,
        rss_fetcher: Callable[..., FeedResult] | None = None,
        xiaoyuzhou_fetcher: Callable[..., FeedResult] | None = None,
        apple_resolver: Callable[[str, float], AppleResolution] | None = None,
        http_get: Callable[..., httpx.Response] | None = None,
        url_validator: Callable[[str], None] | None = None,
        timeout_seconds: float = 30,
    ) -> None:
        self.database = database
        self._custom_rss_fetcher = (
            None if rss_fetcher is None or rss_fetcher is fetch_rss else rss_fetcher
        )
        self.rss_fetcher = rss_fetcher or fetch_rss
        self.xiaoyuzhou_fetcher = xiaoyuzhou_fetcher or fetch_xiaoyuzhou
        self.apple_resolver = apple_resolver or resolve_apple_url
        self.http_get = http_get or httpx.get
        self._explicit_url_validator = url_validator
        self.url_validator = url_validator or validate_preview_url
        self._validate_enclosure_dns = (
            url_validator is not None or http_get is None or http_get is httpx.get
        )
        self.timeout_seconds = min(max(timeout_seconds, 5.0), 45.0)

    def heal(self, *, podcast_id: int, limit: int = 20) -> HealedCatalogFeed:
        with self.database.connect() as connection:
            podcast_row = connection.execute(
                """
                SELECT id, title, author, description, image_url, feed_url,
                       apple_collection_id, raw_lookup_json
                FROM podcasts WHERE id=?
                """,
                (podcast_id,),
            ).fetchone()
            if podcast_row is None:
                raise CatalogFeedHealError("播客不存在。")
            if _podcast_is_private_or_unshared(connection, podcast_id):
                raise CatalogFeedHealError("私有或未公开播客源不执行公共目录自动寻源。")
            existing_rows = connection.execute(
                """
                SELECT id, guid, episode_key, title, published_at, enclosure_url, episode_url
                FROM episodes
                WHERE podcast_id=?
                  AND NOT EXISTS (
                      SELECT 1 FROM episode_private_access pa
                      WHERE pa.episode_id = episodes.id
                  )
                  AND NOT EXISTS (
                      SELECT 1 FROM episode_import_metadata im
                      WHERE im.episode_id = episodes.id AND im.visibility = 'private'
                  )
                ORDER BY published_at DESC, id DESC
                LIMIT 200
                """,
                (podcast_id,),
            ).fetchall()

        current_feed_url = str(podcast_row["feed_url"] or "").strip()
        title = str(podcast_row["title"] or "").strip()
        author = str(podcast_row["author"] or "").strip() or None
        collection_id = str(podcast_row["apple_collection_id"] or "").strip() or None

        # Tier 1: Direct Xiaoyuzhou public podcast page recovery (e.g. dead xyzfm.space bridges).
        xyz_healed = self._try_xiaoyuzhou(
            podcast_id=podcast_id,
            current_feed_url=current_feed_url,
            title=title,
            author=author,
            collection_id=collection_id,
            existing_rows=existing_rows,
            limit=limit,
        )
        if xyz_healed is not None:
            return xyz_healed

        # Tier 2 & 3: Apple Podcasts Lookup feedUrl migration + podcastEpisode directory fallback.
        discovered_cid: str | None = None
        if not collection_id and title:
            discovered_cid = self._discover_apple_collection_id(title=title, author=author)
            collection_id = discovered_cid

        if collection_id:
            apple_healed = self._try_apple_channels(
                podcast_id=podcast_id,
                current_feed_url=current_feed_url,
                title=title,
                author=author,
                podcast_row=podcast_row,
                collection_id=collection_id,
                discovered_collection_id=discovered_cid,
                existing_rows=existing_rows,
                limit=limit,
            )
            if apple_healed is not None:
                return apple_healed

        raise CatalogFeedHealError(
            "播客源站暂时无法访问或订阅源格式异常，未能拉取最新单集；已有内容不受影响，请稍后重试。"
        )

    def apply_identity_updates(self, podcast_id: int, healed: HealedCatalogFeed) -> FeedResult:
        """Persist safe feed_url / apple_collection_id updates without UNIQUE collisions."""
        feed = healed.feed
        with self.database.transaction() as connection:
            if _podcast_is_private_or_unshared(connection, podcast_id):
                raise CatalogFeedHealError("私有或未公开播客源不执行公共目录自动寻源。")
            row = connection.execute(
                "SELECT feed_url, apple_collection_id FROM podcasts WHERE id=?",
                (podcast_id,),
            ).fetchone()
            if row is None:
                return feed
            effective_feed_url = str(row["feed_url"])
            effective_cid = str(row["apple_collection_id"] or "").strip() or None

            if healed.updated_feed_url and healed.updated_feed_url != effective_feed_url:
                _validate_public_url_syntax_and_literal(healed.updated_feed_url)
                taken = connection.execute(
                    "SELECT 1 FROM podcasts WHERE feed_url=? AND id<>?",
                    (healed.updated_feed_url, podcast_id),
                ).fetchone()
                if taken is None:
                    connection.execute(
                        "UPDATE podcasts SET feed_url=? WHERE id=?",
                        (healed.updated_feed_url, podcast_id),
                    )
                    effective_feed_url = healed.updated_feed_url

            if healed.discovered_collection_id and not effective_cid:
                cid_taken = connection.execute(
                    "SELECT 1 FROM podcasts WHERE apple_collection_id=? AND id<>?",
                    (healed.discovered_collection_id, podcast_id),
                ).fetchone()
                if cid_taken is None:
                    connection.execute(
                        "UPDATE podcasts SET apple_collection_id=? WHERE id=?",
                        (healed.discovered_collection_id, podcast_id),
                    )
                    effective_cid = healed.discovered_collection_id

        return feed.model_copy(
            update={
                "podcast": feed.podcast.model_copy(
                    update={
                        "feed_url": effective_feed_url,
                        "apple_collection_id": effective_cid,
                    }
                )
            }
        )

    def _extract_xiaoyuzhou_pid(
        self, current_feed_url: str, existing_rows: Sequence[Any]
    ) -> str | None:
        for candidate in [
            current_feed_url,
            *(str(r["enclosure_url"] or "") for r in existing_rows),
            *(str(r["episode_url"] or "") for r in existing_rows),
        ]:
            match = _XYZ_PODCAST_RE.search(candidate)
            if match:
                return match.group(1)
        for row in existing_rows[:3]:
            eid = _xyz_episode_id(row["episode_url"], row["guid"], row["episode_key"])
            if not eid:
                continue
            try:
                ep_feed = self.xiaoyuzhou_fetcher(
                    f"https://www.xiaoyuzhoufm.com/episode/{eid}",
                    limit=1,
                    timeout_seconds=min(self.timeout_seconds, 15.0),
                )
                match = _XYZ_PODCAST_RE.search(ep_feed.podcast.feed_url)
                if match:
                    return match.group(1)
            except Exception:  # noqa: BLE001 - best-effort pid discovery
                continue
        return None

    @staticmethod
    def _identity_matches(
        *,
        stored_title: str,
        stored_author: str | None,
        candidate_title: str,
        candidate_author: str | None,
        existing_rows: Sequence[Any],
        reconciled: Sequence[EpisodeRecord],
    ) -> bool:
        if _norm_identity(stored_title) and _norm_identity(stored_title) == _norm_identity(
            candidate_title
        ):
            return True
        if (
            stored_author
            and candidate_author
            and _norm_identity(stored_author) == _norm_identity(candidate_author)
        ):
            return True
        existing_keys = {str(r["episode_key"]) for r in existing_rows if r["episode_key"]}
        return any(ep.episode_key in existing_keys for ep in reconciled)

    def _try_xiaoyuzhou(
        self,
        *,
        podcast_id: int,
        current_feed_url: str,
        title: str,
        author: str | None,
        collection_id: str | None,
        existing_rows: Sequence[Any],
        limit: int,
    ) -> HealedCatalogFeed | None:
        del podcast_id
        pid = self._extract_xiaoyuzhou_pid(current_feed_url, existing_rows)
        if not pid:
            return None
        xyz_url = f"https://www.xiaoyuzhoufm.com/podcast/{pid}"
        try:
            raw_feed = self.xiaoyuzhou_fetcher(
                xyz_url, limit=limit, timeout_seconds=self.timeout_seconds
            )
        except Exception:  # noqa: BLE001 - fall through to Apple tiers
            return None
        if not raw_feed.episodes:
            return None
        reconciled = reconcile_healed_episodes(existing_rows, raw_feed.episodes)
        if not self._identity_matches(
            stored_title=title,
            stored_author=author,
            candidate_title=raw_feed.podcast.title,
            candidate_author=raw_feed.podcast.author,
            existing_rows=existing_rows,
            reconciled=reconciled,
        ):
            return None
        healed_feed = raw_feed.model_copy(
            update={
                "podcast": raw_feed.podcast.model_copy(
                    update={
                        "feed_url": current_feed_url,
                        "apple_collection_id": collection_id,
                    }
                ),
                "episodes": reconciled[:limit],
            }
        )
        return HealedCatalogFeed(
            feed=healed_feed,
            strategy="xiaoyuzhou_direct",
            updated_feed_url=xyz_url if xyz_url != current_feed_url else None,
            live_shownotes_feed_url=None,
        )

    def _discover_apple_collection_id(self, *, title: str, author: str | None) -> str | None:
        norm_title = _norm_identity(title)
        norm_author = _norm_identity(author) if author else ""
        if not norm_title:
            return None
        for country in ("cn", "us"):
            try:
                resp = self.http_get(
                    APPLE_SEARCH_URL,
                    params={"term": title, "media": "podcast", "country": country, "limit": 8},
                    headers={"User-Agent": "podcast-news-lab/0.1"},
                    follow_redirects=True,
                    timeout=min(self.timeout_seconds, 15.0),
                )
                resp.raise_for_status()
                results = resp.json().get("results", [])
            except Exception:  # noqa: BLE001
                continue
            matches: list[str] = []
            for item in results:
                if not isinstance(item, dict):
                    continue
                cid = str(item.get("collectionId") or "").strip()
                cname = str(item.get("collectionName") or "").strip()
                aname = str(item.get("artistName") or "").strip()
                tcount = item.get("trackCount")
                if not cid.isdigit() or not cname:
                    continue
                if is_spam_podcast(cname, aname, tcount if isinstance(tcount, int) else None):
                    continue
                if _norm_identity(cname) != norm_title:
                    continue
                if norm_author and aname and _norm_identity(aname) != norm_author:
                    continue
                matches.append(cid)
            if len(matches) == 1:
                return matches[0]
        return None

    def _try_apple_channels(
        self,
        *,
        podcast_id: int,
        current_feed_url: str,
        title: str,
        author: str | None,
        podcast_row: Any,
        collection_id: str,
        discovered_collection_id: str | None,
        existing_rows: Sequence[Any],
        limit: int,
    ) -> HealedCatalogFeed | None:
        del podcast_id
        # Tier 2: Check if Apple Lookup advertises a migrated, working RSS feedUrl.
        try:
            apple = self.apple_resolver(collection_id, min(self.timeout_seconds, 20.0))
        except Exception:  # noqa: BLE001
            apple = None
        if apple is not None and canonical_url(apple.feed_url) != canonical_url(current_feed_url):
            try:
                _validate_public_url_syntax_and_literal(apple.feed_url)
                if self._custom_rss_fetcher is None:
                    rss_feed, resolved_feed_url = _fetch_public_rss_safely(
                        apple.feed_url,
                        requested_count=limit,
                        apple=apple,
                        timeout_seconds=self.timeout_seconds,
                        url_validator=self.url_validator,
                    )
                else:
                    if self._explicit_url_validator is not None:
                        self._explicit_url_validator(apple.feed_url)
                    rss_feed = self._custom_rss_fetcher(
                        apple.feed_url,
                        requested_count=limit,
                        apple=apple,
                        timeout_seconds=self.timeout_seconds,
                        attempts=2,
                    )
                    resolved_feed_url = apple.feed_url
                if rss_feed.episodes:
                    reconciled = reconcile_healed_episodes(existing_rows, rss_feed.episodes)
                    healed_feed = rss_feed.model_copy(
                        update={
                            "podcast": rss_feed.podcast.model_copy(
                                update={
                                    "feed_url": current_feed_url,
                                    "apple_collection_id": collection_id,
                                }
                            ),
                            "episodes": reconciled[:limit],
                        }
                    )
                    return HealedCatalogFeed(
                        feed=healed_feed,
                        strategy="apple_feed_rediscovery",
                        updated_feed_url=resolved_feed_url,
                        discovered_collection_id=discovered_collection_id,
                        live_shownotes_feed_url=resolved_feed_url,
                    )
            except Exception:  # noqa: BLE001 - fall through to Apple episode directory
                pass

        # Tier 3: Apple podcastEpisode directory fallback when origin RSS is down/IP-blocked.
        ep_limit = min(max(limit, 20), 200)
        for country in ("cn", "us"):
            try:
                resp = self.http_get(
                    APPLE_LOOKUP_URL,
                    params={
                        "id": collection_id,
                        "entity": "podcastEpisode",
                        "limit": ep_limit,
                        "country": country,
                    },
                    headers={"User-Agent": "podcast-news-lab/0.1"},
                    follow_redirects=True,
                    timeout=min(self.timeout_seconds, 20.0),
                )
                resp.raise_for_status()
                payload = resp.json()
                results = payload.get("results", [])
            except Exception:  # noqa: BLE001
                continue
            if not isinstance(results, list) or len(results) < 2:
                continue
            pod_meta = results[0] if isinstance(results[0], dict) else {}
            episodes = self._parse_apple_directory_episodes(results[1:], podcast_title=title)
            if not episodes:
                continue
            reconciled = reconcile_healed_episodes(existing_rows, episodes)
            podcast_record = PodcastRecord(
                apple_collection_id=collection_id,
                title=str(pod_meta.get("collectionName") or title).strip() or title,
                author=str(pod_meta.get("artistName") or author or "").strip() or author,
                description=str(podcast_row["description"] or ""),
                image_url=str(
                    pod_meta.get("artworkUrl600")
                    or pod_meta.get("artworkUrl100")
                    or podcast_row["image_url"]
                    or ""
                ).strip()
                or None,
                feed_url=current_feed_url,
                resolved_at=datetime.now(UTC),
                raw_lookup_json=json.dumps(
                    {"provider": "apple-episode-fallback", "collectionId": collection_id},
                    ensure_ascii=False,
                ),
            )
            return HealedCatalogFeed(
                feed=FeedResult(
                    podcast=podcast_record,
                    episodes=reconciled[:limit],
                    requested_count=limit,
                    available_count=len(reconciled),
                ),
                strategy="apple_episode_directory",
                updated_feed_url=None,
                discovered_collection_id=discovered_collection_id,
                live_shownotes_feed_url=None,
            )
        return None

    def _is_safe_public_url(
        self, url: str, host_cache: dict[tuple[str, str, int | None], bool]
    ) -> bool:
        try:
            _validate_public_url_syntax_and_literal(url)
        except ValueError:
            return False
        if not self._validate_enclosure_dns:
            return True
        parsed = urlsplit(url.strip())
        key = (parsed.scheme.lower(), (parsed.hostname or "").lower(), parsed.port)
        cached = host_cache.get(key)
        if cached is not None:
            return cached
        try:
            self.url_validator(url)
            host_cache[key] = True
            return True
        except Exception:  # noqa: BLE001
            host_cache[key] = False
            return False

    def _parse_apple_directory_episodes(
        self, items: Sequence[Any], *, podcast_title: str
    ) -> list[EpisodeRecord]:
        parsed_episodes: list[EpisodeRecord] = []
        host_cache: dict[tuple[str, str, int | None], bool] = {}
        for item in items:
            if not isinstance(item, dict) or item.get("wrapperType") != "podcastEpisode":
                continue
            track_id = str(item.get("trackId") or "").strip()
            ep_title = str(item.get("trackName") or "").strip()
            enclosure_url = str(item.get("episodeUrl") or "").strip()
            release_raw = item.get("releaseDate")
            if (
                not track_id.isdigit()
                or not ep_title
                or not release_raw
                or not self._is_safe_public_url(enclosure_url, host_cache)
            ):
                continue
            description = str(item.get("description") or item.get("shortDescription") or "")
            if is_spam_episode(ep_title, podcast_title):
                continue
            try:
                published = date_parser.parse(str(release_raw))
                if published.tzinfo is None:
                    published = published.replace(tzinfo=UTC)
            except (ValueError, TypeError):
                continue
            millis = item.get("trackTimeMillis")
            duration = (
                float(millis) / 1000.0
                if isinstance(millis, (int, float)) and millis > 0
                else None
            )
            ext = str(item.get("episodeFileExtension") or "").lower()
            mime = {
                "mp3": "audio/mpeg",
                "m4a": "audio/mp4",
                "aac": "audio/aac",
                "wav": "audio/wav",
                "ogg": "audio/ogg",
            }.get(ext)
            raw_image = str(item.get("artworkUrl600") or item.get("artworkUrl160") or "").strip()
            image_url = (
                raw_image if raw_image and self._is_safe_public_url(raw_image, host_cache) else ""
            )
            raw_view = str(item.get("trackViewUrl") or "").strip()
            view_url = (
                raw_view if raw_view and self._is_safe_public_url(raw_view, host_cache) else ""
            )
            item_hash = hashlib.sha256(
                json.dumps(
                    [track_id, ep_title, published.isoformat(), enclosure_url, description],
                    ensure_ascii=False,
                ).encode("utf-8")
            ).hexdigest()
            parsed_episodes.append(
                EpisodeRecord(
                    image_url=image_url or None,
                    guid=f"apple:{track_id}",
                    episode_key=f"apple:{track_id}",
                    title=ep_title,
                    published_at=published,
                    description=description,
                    duration_seconds=duration,
                    enclosure_url=enclosure_url,
                    enclosure_type=mime,
                    enclosure_declared_length=None,
                    episode_url=view_url if view_url.startswith(("http://", "https://")) else None,
                    explicit=None,
                    rss_item_hash=item_hash,
                )
            )
        parsed_episodes.sort(key=lambda ep: ep.published_at, reverse=True)
        return parsed_episodes
