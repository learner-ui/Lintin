from __future__ import annotations

import html
import re
from dataclasses import asdict, dataclass
from typing import Any

import httpx

from podcast_news_lab.discovery.apple_directory_cache import (
    AppleDirectoryBudgetExceeded,
    AppleDirectoryCache,
)
from podcast_news_lab.discovery.apple_episode_page import fetch_episode_page
from podcast_news_lab.discovery.catalog_spam import is_spam_episode, is_spam_podcast

APPLE_SEARCH_URL = "https://itunes.apple.com/search"
APPLE_LOOKUP_URL = "https://itunes.apple.com/lookup"
_responses = AppleDirectoryCache()


class AppleDirectoryError(RuntimeError):
    """Apple's public directory returned no usable response."""


@dataclass(frozen=True)
class AppleDirectoryPodcast:
    collection_id: str
    title: str
    author: str | None
    image_url: str | None
    feed_url: str | None
    genre: str | None
    episode_count: int | None
    apple_url: str | None


@dataclass(frozen=True)
class AppleDirectoryEpisode:
    track_id: str
    collection_id: str
    title: str
    podcast_title: str
    published_at: str | None
    description: str | None
    duration_seconds: float | None
    image_url: str | None
    apple_url: str | None
    enclosure_url: str | None
    feed_url: str | None
    podcast_apple_url: str | None


@dataclass(frozen=True)
class AppleDirectorySearchBundle:
    podcasts: tuple[AppleDirectoryPodcast, ...]
    episodes: tuple[AppleDirectoryEpisode, ...]
    errors: tuple[str, ...]

    def as_payload(self) -> dict[str, Any]:
        return {
            "podcasts": [asdict(item) for item in self.podcasts],
            "episodes": [asdict(item) for item in self.episodes],
            "errors": list(self.errors),
        }


def _request_json(url: str, *, params: dict[str, object]) -> dict[str, Any]:
    key = (url, tuple(sorted(params.items())))
    try:
        return _responses.get(key, lambda: _fetch_json(url, params=params))
    except AppleDirectoryBudgetExceeded as error:
        raise AppleDirectoryError(str(error)) from error


def _fetch_json(url: str, *, params: dict[str, object]) -> dict[str, Any]:
    try:
        response = httpx.get(
            url,
            params=params,
            timeout=20,
            follow_redirects=True,
            headers={"User-Agent": "podcast-news-lab/0.1"},
        )
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise AppleDirectoryError(str(exc)) from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("results"), list):
        raise AppleDirectoryError("Apple directory response has no results array")
    return payload


def _text(value: object, *, limit: int | None = None) -> str | None:
    cleaned = html.unescape(re.sub(r"<[^>]+>", " ", str(value or "")))
    cleaned = " ".join(cleaned.split())
    if not cleaned:
        return None
    if limit is not None and len(cleaned) > limit:
        return f"{cleaned[: limit - 1].rstrip()}…"
    return cleaned


def _int(value: object) -> int | None:
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _float(value: object) -> float | None:
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _identity(value: object) -> str | None:
    raw = str(value or "").strip()
    return raw if raw and raw.isdigit() else None


def _normalized(value: str) -> str:
    return "".join(character.casefold() for character in value if character.isalnum())


def parse_podcasts(payload: dict[str, Any]) -> tuple[AppleDirectoryPodcast, ...]:
    podcasts: list[AppleDirectoryPodcast] = []
    seen: set[str] = set()
    for raw in payload.get("results", []):
        if not isinstance(raw, dict):
            continue
        collection_id = _identity(raw.get("collectionId"))
        title = _text(raw.get("collectionName"))
        if collection_id is None or title is None or collection_id in seen:
            continue
        seen.add(collection_id)
        # Engagement-selling adverts listed as podcasts never leave the adapter.
        if is_spam_podcast(title, _text(raw.get("artistName")), _int(raw.get("trackCount"))):
            continue
        podcasts.append(
            AppleDirectoryPodcast(
                collection_id=collection_id,
                title=title,
                author=_text(raw.get("artistName")),
                image_url=_text(raw.get("artworkUrl600") or raw.get("artworkUrl100")),
                feed_url=_text(raw.get("feedUrl")),
                genre=_text(raw.get("primaryGenreName")),
                episode_count=_int(raw.get("trackCount")),
                apple_url=_text(raw.get("collectionViewUrl")),
            )
        )
    return tuple(podcasts)


def parse_episodes(
    payload: dict[str, Any],
    *,
    podcasts_by_id: dict[str, AppleDirectoryPodcast],
) -> tuple[AppleDirectoryEpisode, ...]:
    episodes: list[AppleDirectoryEpisode] = []
    seen: set[str] = set()
    for raw in payload.get("results", []):
        if not isinstance(raw, dict):
            continue
        if raw.get("wrapperType") != "podcastEpisode" and raw.get("kind") != "podcast-episode":
            continue
        track_id = _identity(raw.get("trackId"))
        collection_id = _identity(raw.get("collectionId"))
        title = _text(raw.get("trackName"))
        podcast_title = _text(raw.get("collectionName"))
        if (
            track_id is None
            or collection_id is None
            or title is None
            or podcast_title is None
            or track_id in seen
        ):
            continue
        seen.add(track_id)
        if is_spam_episode(title, podcast_title):
            continue
        podcast = podcasts_by_id.get(collection_id)
        duration_milliseconds = _float(raw.get("trackTimeMillis"))
        episodes.append(
            AppleDirectoryEpisode(
                track_id=track_id,
                collection_id=collection_id,
                title=title,
                podcast_title=podcast_title,
                published_at=_text(raw.get("releaseDate")),
                description=_text(raw.get("description") or raw.get("shortDescription"), limit=640),
                duration_seconds=(
                    duration_milliseconds / 1000 if duration_milliseconds is not None else None
                ),
                image_url=_text(
                    raw.get("artworkUrl600") or raw.get("artworkUrl160") or raw.get("artworkUrl100")
                ),
                apple_url=_text(raw.get("trackViewUrl")),
                enclosure_url=_text(raw.get("episodeUrl")),
                feed_url=podcast.feed_url if podcast else None,
                podcast_apple_url=podcast.apple_url if podcast else None,
            )
        )
    return tuple(episodes)


class AppleDirectoryClient:
    def search_podcasts(
        self,
        *,
        query: str,
        country: str,
        limit: int,
    ) -> tuple[AppleDirectoryPodcast, ...]:
        payload = _request_json(
            APPLE_SEARCH_URL,
            params={
                "term": query,
                "country": country,
                "media": "podcast",
                "entity": "podcast",
                "limit": limit,
            },
        )
        return parse_podcasts(payload)

    def search_episode_feeds(
        self,
        *,
        query: str,
        country: str,
        limit: int,
    ) -> tuple[tuple[str, str], ...]:
        """(episode title, show feed URL) for an episode-title search; adverts excluded."""
        payload = _request_json(
            APPLE_SEARCH_URL,
            params={
                "term": query,
                "country": country,
                "media": "podcast",
                "entity": "podcastEpisode",
                "limit": limit,
            },
        )
        hits = []
        for raw in payload.get("results", []):
            if not isinstance(raw, dict):
                continue
            title, show = _text(raw.get("trackName")), _text(raw.get("collectionName"))
            feed_url = _text(raw.get("feedUrl"))
            if title and feed_url and not is_spam_episode(title, show):
                hits.append((title, feed_url))
        return tuple(hits)

    def search_content(
        self,
        *,
        query: str,
        country: str,
        podcast_limit: int,
        episode_limit: int,
        matched_podcast_limit: int = 2,
    ) -> AppleDirectorySearchBundle:
        errors: list[str] = []
        podcasts: tuple[AppleDirectoryPodcast, ...] = ()
        direct_episodes: tuple[AppleDirectoryEpisode, ...] = ()

        try:
            podcasts = self.search_podcasts(
                query=query,
                country=country,
                limit=podcast_limit,
            )
        except AppleDirectoryError as exc:
            errors.append(f"podcast search: {exc}")

        podcasts_by_id = {item.collection_id: item for item in podcasts}
        try:
            direct_payload = _request_json(
                APPLE_SEARCH_URL,
                params={
                    "term": query,
                    "country": country,
                    "media": "podcast",
                    "entity": "podcastEpisode",
                    "limit": episode_limit,
                },
            )
            direct_episodes = parse_episodes(
                direct_payload,
                podcasts_by_id=podcasts_by_id,
            )
        except AppleDirectoryError as exc:
            errors.append(f"episode search: {exc}")

        normalized_query = _normalized(query)
        matched_podcasts = [
            podcast
            for podcast in podcasts
            if normalized_query and normalized_query in _normalized(podcast.title)
        ][:matched_podcast_limit]

        # Direct episode relevance must not be displaced by an entire show archive.
        collected: list[AppleDirectoryEpisode] = list(direct_episodes[:episode_limit])
        seen_track_ids: set[str] = {item.track_id for item in collected}
        for podcast in matched_podcasts:
            if len(collected) >= episode_limit:
                break
            try:
                lookup_payload = _request_json(
                    APPLE_LOOKUP_URL,
                    params={
                        "id": podcast.collection_id,
                        "country": country,
                        "media": "podcast",
                        "entity": "podcastEpisode",
                        "limit": episode_limit,
                    },
                )
                lookup_episodes = parse_episodes(
                    lookup_payload,
                    podcasts_by_id=podcasts_by_id,
                )
            except AppleDirectoryError as exc:
                errors.append(f"episode lookup {podcast.collection_id}: {exc}")
                continue
            for episode in lookup_episodes:
                if episode.track_id not in seen_track_ids:
                    seen_track_ids.add(episode.track_id)
                    collected.append(episode)
                    if len(collected) >= episode_limit:
                        break
            if len(collected) >= episode_limit:
                break

        for episode in direct_episodes:
            if len(collected) >= episode_limit:
                break
            if episode.track_id in seen_track_ids:
                continue
            seen_track_ids.add(episode.track_id)
            collected.append(episode)

        if errors and not podcasts and not collected:
            raise AppleDirectoryError("; ".join(errors))
        return AppleDirectorySearchBundle(
            podcasts=podcasts,
            episodes=tuple(collected),
            errors=tuple(errors),
        )

    def lookup_episode(
        self,
        *,
        track_id: str,
        collection_id: str,
        country: str = "cn",
    ) -> AppleDirectoryEpisode:
        """Resolve one directory episode by stable Apple identities.

        The browser only supplies the opaque numeric identities returned by
        search.  The provider lookup is repeated server-side so callers cannot
        forge an enclosure URL or episode metadata before it is written to the
        public catalog.  Apple Lookup returns nothing for an episode's own
        track ID, so the podcast's lookup (its latest 200 episodes) is read.
        """
        payload = _request_json(
            APPLE_LOOKUP_URL,
            params={
                "id": collection_id,
                "country": country,
                "media": "podcast",
                "entity": "podcastEpisode",
                "limit": 200,
            },
        )
        podcast = AppleDirectoryPodcast(
            collection_id=collection_id,
            title="",
            author=None,
            image_url=None,
            feed_url=None,
            genre=None,
            episode_count=None,
            apple_url=None,
        )
        episodes = parse_episodes(payload, podcasts_by_id={collection_id: podcast})
        for episode in episodes:
            if episode.track_id == track_id and episode.collection_id == collection_id:
                return episode
        # Lookup is a latest-200 window, not a claim that older search hits do
        # not exist. The public episode page carries the exact stable identity.
        try:
            payload = _responses.get(
                ("episode-page", collection_id, track_id, country),
                lambda: fetch_episode_page(
                    collection_id=collection_id, track_id=track_id, country=country
                ),
            )
            for episode in parse_episodes(payload, podcasts_by_id={collection_id: podcast}):
                if episode.track_id == track_id and episode.collection_id == collection_id:
                    return episode
        except (httpx.HTTPError, ValueError, AppleDirectoryBudgetExceeded) as error:
            raise AppleDirectoryError(
                "Apple episode metadata is temporarily unavailable"
            ) from error
        raise AppleDirectoryError("Apple episode page did not return a matching episode")
