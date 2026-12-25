"""Mirror a reference site's editorial collections as public, metadata-only collections.

Temporary starting point requested by the user (2026-10-26): the developer copies the
collection list a reference site shows today (names, subtitles and the episodes in each) so
the product starts from the same editorial set; "Podwise" in names becomes "聆听". Episodes are
found in our public catalog or through the show's public RSS feed (located with Apple
Search) and written metadata-only. Nothing is fetched from the reference site here: the
captured list is an input file. Provenance stays in `selection_basis`, which the UI never
shows. Our own selection rules replace this once the reference logic is understood.
"""

from __future__ import annotations

import contextlib
import difflib
import json
import logging
import re
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.apple_directory import AppleDirectoryClient
from podcast_news_lab.discovery.collection_store import SQLiteDiscoveryCollectionStore
from podcast_news_lab.discovery.podcast_identity import normalize_text
from podcast_news_lab.feeds.external import fetch_external_source
from podcast_news_lab.feeds.rss import fetch_rss
from podcast_news_lab.schemas import EpisodeRecord, FeedResult
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore

SELECTION_BASIS = "reference_mirror_v1"
CURATOR = "聆听"
LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class ReferenceEpisode:
    title: str
    podcast: str
    published: date | None


@dataclass(frozen=True)
class ReferenceCollection:
    key: str
    name: str
    description: str | None
    episodes: tuple[ReferenceEpisode, ...]


@dataclass
class ShowOutcome:
    podcast_ids: set[int] = field(default_factory=set)
    source: str = "catalog"
    error: str | None = None


def _rename(text: str | None) -> str | None:
    return re.sub(r"Podwise", "聆听", text) if text else text


def _date(value: str | None) -> date | None:
    for pattern in ("%d %b %Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(str(value or "").strip(), pattern).date()
        except ValueError:
            continue
    return None


def load_reference_collections(path: Path) -> tuple[ReferenceCollection, ...]:
    """Read the captured list.

    Format: [{id, card: [name, subtitle, …], episodes: [{title, podcast, date}]}].
    """
    collections = []
    for item in json.loads(path.read_text(encoding="utf-8")):
        card = [str(line) for line in item.get("card") or []]
        episodes = tuple(
            ReferenceEpisode(
                title=str(episode["title"]).strip(),
                podcast=str(episode["podcast"]).strip(),
                published=_date(episode.get("date")),
            )
            for episode in item.get("episodes") or []
            if str(episode.get("title") or "").strip() and str(episode.get("podcast") or "").strip()
        )
        if card and episodes:
            collections.append(
                ReferenceCollection(
                    key=str(item["id"]),
                    name=card[0],
                    description=card[1] if len(card) > 1 else None,
                    episodes=episodes,
                )
            )
    return tuple(collections)


_NUMBERING = re.compile(r"(?:part|vol(?:ume)?|ep(?:isode)?|season|第)\s*\.?\s*([0-9]+|[ivx]+)\b")


def _numbering(title: str) -> set[str]:
    return set(_NUMBERING.findall(title.casefold()))


def _same_episode(wanted: ReferenceEpisode, title: str, published: date | None) -> bool:
    """Same title after normalization; otherwise only a close retitle of the same day, and
    never two items whose part/volume/episode numbers differ ("Part 1" vs "Part 2")."""
    left, right = normalize_text(wanted.title), normalize_text(title)
    if not left or not right:
        return False
    if left == right:
        return True
    marks, other = _numbering(wanted.title), _numbering(title)
    if marks and other and marks != other:
        return False
    # Containment only when the extra text is substantial, never "Volume I" inside "Volume II".
    longer_by = abs(len(left) - len(right))
    if min(len(left), len(right)) >= 12 and longer_by >= 4 and (left in right or right in left):
        return True
    near = (
        wanted.published is not None
        and published is not None
        and abs((wanted.published - published).days) <= 1
    )
    return near and difflib.SequenceMatcher(None, left, right).ratio() >= 0.6


def _pair(
    episodes: Sequence[ReferenceEpisode],
    candidates: Sequence[Any],
    *,
    title: Callable[[Any], str],
    published: Callable[[Any], date | None],
    key: Callable[[Any], Any],
    pins: Mapping[str, Any] | None = None,
    exclude: set[Any] | None = None,
) -> list[tuple[ReferenceEpisode, Any]]:
    """Pair wanted episodes with candidates, each candidate at most once.

    Pins (reference title -> key, for items renamed since capture) and exact titles are
    settled before any fuzzy match, so "Microsoft Volume I" never takes "Volume II" and
    "Part 1" never takes "Part 2" of the same day."""
    pairs: dict[int, Any] = {}
    taken: set[Any] = set(exclude or ())
    exact = {}
    for candidate in candidates:
        exact.setdefault(normalize_text(title(candidate)), candidate)
    for index, episode in enumerate(episodes):
        pinned = (pins or {}).get(episode.title)
        candidate = (
            next((item for item in candidates if key(item) == pinned), None)
            if pinned
            else exact.get(normalize_text(episode.title))
        )
        if candidate is not None and key(candidate) not in taken:
            pairs[index] = candidate
            taken.add(key(candidate))
    for index, episode in enumerate(episodes):
        if index in pairs or (pins or {}).get(episode.title):
            continue
        candidate = next(
            (
                item
                for item in candidates
                if key(item) not in taken and _same_episode(episode, title(item), published(item))
            ),
            None,
        )
        if candidate is not None:
            pairs[index] = candidate
            taken.add(key(candidate))
    return [(episodes[index], pairs[index]) for index in sorted(pairs)]


def _matches(
    episodes: Sequence[ReferenceEpisode],
    feed: FeedResult,
    pins: Mapping[str, str] | None = None,
    exclude: set[str] | None = None,
) -> list[tuple[ReferenceEpisode, EpisodeRecord]]:
    return _pair(
        episodes,
        feed.episodes,
        title=lambda item: item.title,
        published=lambda item: _published(item.published_at),
        key=lambda item: item.episode_key,
        pins=pins,
        exclude=exclude,
    )


def _published(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).date()
    except ValueError:
        return None


def find_show_feed(
    show: str,
    *,
    search: Callable[..., Sequence[Any]],
    fetch_feed: Callable[..., FeedResult],
    pause: Callable[[float], None],
) -> FeedResult:
    """The show's public RSS feed, located through Apple Search (Chinese names try cn first)."""
    wanted = normalize_text(show)
    chinese = any("\u3400" <= char <= "\u9fff" for char in show)
    for country in ("cn", "us") if chinese else ("us", "cn"):
        results = search(query=show, country=country, limit=10)
        pause(3.1)
        for item in results:
            name = normalize_text(item.title)
            close = name == wanted or (
                min(len(name), len(wanted)) >= 6 and (name in wanted or wanted in name)
            )
            if close and item.feed_url:
                return fetch_feed(item.feed_url, requested_count=2000, timeout_seconds=60)
    raise LookupError("no Apple Podcasts listing with a public feed")


def _keep(
    feed: FeedResult,
    missing: list[ReferenceEpisode],
    kept: list[FeedResult],
    pins: Mapping[str, str] | None = None,
) -> list[ReferenceEpisode]:
    """Keep the part of `feed` that carries wanted episodes; return those still missing."""
    matched = _matches(missing, feed, pins)
    if not matched:
        return missing
    records = {record.episode_key: record for _, record in matched}
    kept.append(feed.model_copy(update={"episodes": list(records.values())}))
    taken = dict(matched)
    return [episode for episode in missing if episode not in taken]


def youtube_episode_feed(title: str) -> FeedResult | None:
    """A video whose title matches, read as metadata through the existing YouTube importer."""
    import yt_dlp

    options = {"quiet": True, "no_warnings": True, "skip_download": True, "extract_flat": True}
    with yt_dlp.YoutubeDL(options) as client:
        found = client.extract_info(f"ytsearch5:{title}", download=False) or {}
    for entry in found.get("entries") or []:
        wanted = ReferenceEpisode(title=title, podcast="", published=None)
        if entry.get("id") and _same_episode(wanted, str(entry.get("title") or ""), None):
            url = f"https://www.youtube.com/watch?v={entry['id']}"
            return fetch_external_source(url, 1, timeout_seconds=60)
    return None


def prefetch_reference_feeds(
    collections: Sequence[ReferenceCollection],
    *,
    search: Callable[..., Sequence[Any]] | None = None,
    episode_search: Callable[..., Sequence[tuple[str, str]]] | None = None,
    fetch_feed: Callable[..., FeedResult] = fetch_rss,
    youtube: Callable[[str], FeedResult | None] | None = youtube_episode_feed,
    pause: Callable[[float], None] = time.sleep,
    existing: Mapping[str, Sequence[FeedResult]] | None = None,
    pins: Mapping[str, Mapping[str, str]] | None = None,
) -> dict[str, Any]:
    """Read feeds on a host that can reach them and keep only the wanted episodes, so a host
    that cannot (a mainland server) imports from this file without going online.

    Order per show: its own Apple-listed feed; then, episode by episode, the feed Apple's
    episode search names for that title (catches shows listed under another name); then a
    YouTube video with that title. `existing` reuses an earlier file and only fills the gaps."""
    client = AppleDirectoryClient() if search is None or episode_search is None else None
    search = search or client.search_podcasts
    episode_search = episode_search or client.search_episode_feeds
    wanted: dict[str, list[ReferenceEpisode]] = {}
    for collection in collections:
        for episode in collection.episodes:
            if episode not in wanted.setdefault(episode.podcast, []):
                wanted[episode.podcast].append(episode)
    feeds: dict[str, list[FeedResult]] = {}
    errors: dict[str, str] = {}
    for show, episodes in wanted.items():
        kept: list[FeedResult] = []
        missing = list(episodes)

        show_pins = (pins or {}).get(show)
        for feed in (existing or {}).get(show, ()):
            missing = _keep(feed, missing, kept, show_pins)
        if missing and not (existing and show in existing):
            try:
                feed = find_show_feed(show, search=search, fetch_feed=fetch_feed, pause=pause)
                missing = _keep(feed, missing, kept)
            except Exception as exc:  # noqa: BLE001 - fall through to episode-level lookups
                errors[show] = str(exc)[:300]
        for episode in list(missing):
            if episode not in missing:
                continue  # an earlier episode's feed already carried it
            chinese = any("\u3400" <= char <= "\u9fff" for char in episode.title)
            for country in ("cn", "us") if chinese else ("us", "cn"):
                try:
                    hits = episode_search(query=episode.title, country=country, limit=10)
                except Exception:  # noqa: BLE001 - try the next storefront
                    hits = ()
                pause(3.1)
                url = next(
                    (feed_url for title, feed_url in hits if _same_episode(episode, title, None)),
                    None,
                )
                if url:
                    # A feed that cannot be read leaves YouTube as the last resort.
                    with contextlib.suppress(Exception):
                        feed = fetch_feed(url, requested_count=2000, timeout_seconds=60)
                        missing = _keep(feed, missing, kept)
                    break
            if episode in missing and youtube is not None:
                try:
                    video = youtube(episode.title)
                except Exception:  # noqa: BLE001 - leave it unresolved
                    video = None
                if video is not None:
                    missing = _keep(video, missing, kept)
        if kept:
            feeds[show] = [feed.model_dump(mode="json") for feed in kept]
        if missing:
            errors[show] = f"{len(missing)} of {len(episodes)} wanted episodes not found"
        else:
            errors.pop(show, None)
    return {"feeds": feeds, "errors": errors, "pins": dict(pins or {})}


def load_prefetched_pins(path: Path) -> dict[str, dict[str, str]]:
    """Explicit pairs {show: {reference title: episode key}} kept beside the feeds."""
    return json.loads(path.read_text(encoding="utf-8")).get("pins") or {}


def load_prefetched_feeds(path: Path) -> dict[str, list[FeedResult]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    return {
        show: [
            FeedResult.model_validate(feed)
            for feed in (value if isinstance(value, list) else [value])
        ]
        for show, value in payload["feeds"].items()
    }


class ReferenceCollectionImporter:
    def __init__(
        self,
        database: Database,
        *,
        search: Callable[..., Sequence[Any]] | None = None,
        fetch_feed: Callable[..., FeedResult] = fetch_rss,
        pause: Callable[[float], None] = time.sleep,
        prefetched: Mapping[str, Sequence[FeedResult]] | None = None,
        pins: Mapping[str, Mapping[str, str]] | None = None,
    ) -> None:
        self.database = database
        self.search = search or AppleDirectoryClient().search_podcasts
        self.fetch_feed = fetch_feed
        self.pause = pause
        # Feeds read elsewhere (a host that can reach them); then this host never goes online.
        self.prefetched = prefetched
        self.pins = pins or {}
        self.public = SQLitePublicCorpusStore(database)

    def _catalog_episodes(self, show: str) -> list[tuple[int, int, str, date | None, str]]:
        """(podcast id, episode id, title, date, key) of public shows whose name matches."""
        wanted = normalize_text(show)
        with self.database.connect() as connection:
            podcasts = [
                int(row[0])
                for row in connection.execute(
                    """
                    SELECT DISTINCT podcast.id, podcast.title FROM podcasts podcast
                    JOIN corpus_podcast_memberships membership ON membership.podcast_id=podcast.id
                    JOIN search_corpora corpus
                        ON corpus.id=membership.corpus_id AND corpus.slug='public'
                    """
                )
                if normalize_text(row[1]) == wanted
            ]
            if not podcasts:
                return []
            placeholders = ",".join("?" for _ in podcasts)
            rows = connection.execute(
                f"""
                SELECT episode.podcast_id, episode.id, episode.title, episode.published_at,
                       episode.episode_key
                FROM episodes episode
                JOIN corpus_episode_memberships membership ON membership.episode_id=episode.id
                JOIN search_corpora corpus
                    ON corpus.id=membership.corpus_id AND corpus.slug='public'
                WHERE episode.podcast_id IN ({placeholders})
                  AND NOT EXISTS (
                      SELECT 1 FROM episode_private_access private_access
                      WHERE private_access.episode_id=episode.id
                  )
                """,  # noqa: S608 - placeholders only
                podcasts,
            ).fetchall()
        return [(int(r[0]), int(r[1]), str(r[2]), _published(r[3]), str(r[4])) for r in rows]

    def _feeds_for(self, show: str) -> Sequence[FeedResult]:
        if self.prefetched is not None:
            if not self.prefetched.get(show):
                raise LookupError("not in the prefetched feeds")
            return self.prefetched[show]
        return [
            find_show_feed(show, search=self.search, fetch_feed=self.fetch_feed, pause=self.pause)
        ]

    def resolve(
        self, collections: Sequence[ReferenceCollection], *, apply: bool
    ) -> tuple[dict[tuple[str, str], int], dict[str, ShowOutcome]]:
        """Episode ids keyed by (show, title); RSS lookups only for episodes not yet cataloged."""
        wanted: dict[str, list[ReferenceEpisode]] = {}
        for collection in collections:
            for episode in collection.episodes:
                wanted.setdefault(episode.podcast, []).append(episode)
        found: dict[tuple[str, str], int] = {}
        outcomes: dict[str, ShowOutcome] = {}
        for show, episodes in wanted.items():
            outcome = outcomes.setdefault(show, ShowOutcome())
            unique = list(dict.fromkeys(episodes))
            catalog_pairs = _pair(
                unique,
                self._catalog_episodes(show),
                title=lambda row: row[2],
                published=lambda row: row[3],
                key=lambda row: row[1],
            )
            for episode, row in catalog_pairs:
                found[(show, episode.title)] = row[1]
                outcome.podcast_ids.add(row[0])
            matched_titles = {episode.title for episode, _ in catalog_pairs}
            used_keys = {row[4] for _, row in catalog_pairs}
            missing = [episode for episode in unique if episode.title not in matched_titles]
            if not missing:
                continue
            try:
                feeds = self._feeds_for(show)
            except Exception as exc:  # noqa: BLE001 - one show must not stop the rest
                outcome.error = str(exc)[:300]
                LOGGER.warning("参考合集节目未找到 %s: %s", show, exc)
                continue
            outcome.source = "rss"
            for feed in feeds:
                matched = _matches(missing, feed, self.pins.get(show), exclude=used_keys)
                used_keys.update(record.episode_key for _, record in matched)
                if not matched:
                    continue
                missing = [episode for episode in missing if episode not in dict(matched)]
                if not apply:
                    for episode, _ in matched:
                        found[(show, episode.title)] = 0
                    continue
                records = list({record.episode_key: record for _, record in matched}.values())
                catalog_sync = self.public.sync_catalog(
                    feed.model_copy(update={"episodes": records}),
                    discovery_source="reference-collection",
                    processing_policy="metadata_only",
                )
                outcome.podcast_ids.add(catalog_sync.podcast_id)
                ids = dict(
                    zip((r.episode_key for r in records), catalog_sync.episode_ids, strict=True)
                )
                for episode, record in matched:
                    found[(show, episode.title)] = ids[record.episode_key]
            if missing:
                outcome.error = f"{len(missing)} wanted episodes not in any feed"
        return found, outcomes

    def run(self, collections: Sequence[ReferenceCollection], *, apply: bool) -> dict[str, Any]:
        found, outcomes = self.resolve(collections, apply=apply)
        store = SQLiteDiscoveryCollectionStore(self.database)
        report = []
        published: list[str] = []
        for position, collection in enumerate(collections, start=1):
            episode_ids = tuple(
                found[(episode.podcast, episode.title)]
                for episode in collection.episodes
                if (episode.podcast, episode.title) in found
            )
            collection_id = f"ref-{collection.key}"
            report.append(
                {
                    "id": collection_id,
                    "name": _rename(collection.name),
                    "wanted": len(collection.episodes),
                    "resolved": len(episode_ids),
                }
            )
            if not apply or not episode_ids:
                continue
            store.replace_editorial_collection(
                collection_id=collection_id,
                name=_rename(collection.name) or collection.name,
                description=_rename(collection.description),
                episode_ids=episode_ids,
                curator_name=CURATOR,
                selection_basis=SELECTION_BASIS,
                sort_order=position,
            )
            published.append(collection_id)
        retired = store.unpublish_except(tuple(published)) if apply and published else 0
        unresolved = [
            {"podcast": show, "error": outcome.error}
            for show, outcome in outcomes.items()
            if outcome.error
        ]
        return {
            "applied": apply,
            "collections": report,
            "published": len(published),
            "retired": retired,
            "episodes_wanted": sum(item["wanted"] for item in report),
            "episodes_resolved": sum(item["resolved"] for item in report),
            "unresolved_shows": unresolved,
        }
