"""Application service for Apple podcast directory search projections."""

from __future__ import annotations

import unicodedata
from collections.abc import Callable, Iterable
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.apple_directory import (
    AppleDirectoryClient,
    AppleDirectoryError,
)
from podcast_news_lab.discovery.apple_regional_search import regional_search
from podcast_news_lab.discovery.popularity_store import PodcastPopularityStore
from podcast_news_lab.discovery.search_popularity import PodcastPopularity
from podcast_news_lab.presentation.episode_text import plain_text


class AppleSearchService:
    """Map Apple directory results to local podcast and episode identities."""

    def __init__(
        self,
        database: Database,
        *,
        client_factory: Callable[[], AppleDirectoryClient] = AppleDirectoryClient,
        describe: Callable[[Iterable[str]], dict[str, str]] | None = None,
    ) -> None:
        self.database = database
        self.client_factory = client_factory
        self.describe = describe
        self.popularity = PodcastPopularity(PodcastPopularityStore(database))

    @staticmethod
    def _title_identity(value: object) -> str:
        normalized = unicodedata.normalize("NFKC", str(value or ""))
        return "".join(character.casefold() for character in normalized if character.isalnum())

    def _mark_directory_podcasts(self, results: list[dict[str, Any]]) -> None:
        feed_urls = tuple(str(item["feed_url"]) for item in results if item.get("feed_url"))
        collection_ids = tuple(
            str(item["collection_id"]) for item in results if item.get("collection_id")
        )
        titles = tuple(dict.fromkeys(str(item["title"]) for item in results if item.get("title")))
        podcast_ids_by_feed: dict[str, int] = {}
        podcast_ids_by_collection: dict[str, int] = {}
        podcast_ids_by_title: dict[str, int] = {}
        descriptions: dict[int, str | None] = {}
        conditions: list[str] = []
        parameters: list[str] = []
        if feed_urls:
            conditions.append(f"feed_url IN ({','.join('?' for _ in feed_urls)})")
            parameters.extend(feed_urls)
        if collection_ids:
            conditions.append(f"apple_collection_id IN ({','.join('?' for _ in collection_ids)})")
            parameters.extend(collection_ids)
        if titles:
            conditions.append(f"title IN ({','.join('?' for _ in titles)})")
            parameters.extend(titles)
        if conditions:
            with self.database.connect() as connection:
                rows = connection.execute(
                    f"""
                    SELECT id, feed_url, apple_collection_id, title, description
                    FROM podcasts
                    WHERE {" OR ".join(conditions)}
                    """,  # noqa: S608 - placeholders are generated from values
                    parameters,
                ).fetchall()
            podcast_ids_by_feed = {
                str(row["feed_url"]): int(row["id"]) for row in rows if row["feed_url"]
            }
            podcast_ids_by_collection = {
                str(row["apple_collection_id"]): int(row["id"])
                for row in rows
                if row["apple_collection_id"]
            }
            podcast_ids_by_title = {
                self._title_identity(row["title"]): int(row["id"]) for row in rows if row["title"]
            }
            descriptions = {int(row["id"]): row["description"] for row in rows}
        for item in results:
            item["podcast_id"] = (
                podcast_ids_by_feed.get(str(item.get("feed_url") or ""))
                or podcast_ids_by_collection.get(str(item.get("collection_id") or ""))
                or podcast_ids_by_title.get(self._title_identity(item.get("title")))
            )
            # Apple's search response has no podcast description; a known show has its own.
            if item["podcast_id"] is not None:
                item["description"] = plain_text(descriptions.get(item["podcast_id"])) or None

    def _describe_directory_podcasts(self, results: list[dict[str, Any]]) -> None:
        """Read the description of shows not yet in the catalog from their RSS channel."""
        missing = [
            item
            for item in results
            if item.get("podcast_id") is None and not item.get("description")
        ]
        feed_urls = [str(item["feed_url"]) for item in missing if item.get("feed_url")]
        found = self.describe(feed_urls) if self.describe and feed_urls else {}
        for item in missing:
            item["description"] = found.get(str(item.get("feed_url") or ""))

    def search_podcasts(
        self,
        *,
        query: str,
        country: str,
        limit: int,
    ) -> list[dict[str, Any]]:
        podcasts = self.client_factory().search_podcasts(
            query=query,
            country=country,
            limit=limit,
        )
        results = [
            {
                "collection_id": item.collection_id,
                "title": item.title,
                "author": item.author,
                "image_url": item.image_url,
                "feed_url": item.feed_url,
                "genre": item.genre,
                "episode_count": item.episode_count,
                "apple_url": item.apple_url,
            }
            for item in podcasts
        ]
        self._mark_directory_podcasts(results)
        return results

    def search_content(
        self,
        *,
        query: str,
        country: str,
        podcast_limit: int,
        episode_limit: int,
        expand: bool = False,
    ) -> dict[str, Any]:
        client = self.client_factory()
        arguments = dict(
            query=query, country=country, podcast_limit=podcast_limit, episode_limit=episode_limit
        )
        payload = (
            regional_search(client, **arguments)
            if expand
            else client.search_content(**arguments).as_payload()
        )
        podcasts = payload["podcasts"]
        episodes = payload["episodes"]
        self._mark_directory_podcasts(podcasts)
        self._describe_directory_podcasts(podcasts)
        play_counts = self.popularity.play_counts(
            [(item.get("title"), item.get("author")) for item in podcasts]
        )
        for item, plays in zip(podcasts, play_counts, strict=True):
            item["popularity"] = plays
        podcast_ids_by_collection = {
            str(item["collection_id"]): int(item["podcast_id"])
            for item in podcasts
            if item.get("podcast_id") is not None
        }

        # Direct episode search can return a collection that did not rank in
        # the podcast search response. Resolve that stable Apple identity from
        # the local catalog as well, so an already-known podcast/episode is not
        # rendered as a second directory-only card.
        episode_collection_ids = tuple(
            dict.fromkeys(
                str(item["collection_id"]) for item in episodes if item.get("collection_id")
            )
        )
        missing_collection_ids = tuple(
            collection_id
            for collection_id in episode_collection_ids
            if collection_id not in podcast_ids_by_collection
        )
        if missing_collection_ids:
            placeholders = ",".join("?" for _ in missing_collection_ids)
            with self.database.connect() as connection:
                rows = connection.execute(
                    f"""
                    SELECT id, apple_collection_id
                    FROM podcasts
                    WHERE apple_collection_id IN ({placeholders})
                    """,  # noqa: S608 - placeholders are generated from values
                    missing_collection_ids,
                ).fetchall()
            podcast_ids_by_collection.update(
                {
                    str(row["apple_collection_id"]): int(row["id"])
                    for row in rows
                    if row["apple_collection_id"]
                }
            )

        enclosure_urls = tuple(
            dict.fromkeys(
                str(item["enclosure_url"]) for item in episodes if item.get("enclosure_url")
            )
        )
        apple_urls = tuple(
            dict.fromkeys(str(item["apple_url"]) for item in episodes if item.get("apple_url"))
        )
        episode_by_url: dict[str, tuple[int, int]] = {}
        episode_by_title: dict[tuple[int, str], tuple[int, int]] = {}
        conditions: list[str] = []
        parameters: list[str] = []
        if enclosure_urls:
            placeholders = ",".join("?" for _ in enclosure_urls)
            conditions.append(f"e.enclosure_url IN ({placeholders})")
            parameters.extend(enclosure_urls)
        if apple_urls:
            placeholders = ",".join("?" for _ in apple_urls)
            conditions.extend(
                (
                    f"e.episode_url IN ({placeholders})",
                    f"im.request_url IN ({placeholders})",
                )
            )
            parameters.extend(apple_urls)
            parameters.extend(apple_urls)
        if conditions:
            with self.database.connect() as connection:
                rows = connection.execute(
                    f"""
                    SELECT e.id, e.podcast_id, e.enclosure_url, e.episode_url,
                           im.request_url
                    FROM episodes e
                    LEFT JOIN episode_import_metadata im ON im.episode_id=e.id
                    WHERE {" OR ".join(conditions)}
                    """,  # noqa: S608 - placeholders are generated from values
                    parameters,
                ).fetchall()
            for row in rows:
                identity = (int(row["id"]), int(row["podcast_id"]))
                for value in (row["enclosure_url"], row["episode_url"], row["request_url"]):
                    if value:
                        episode_by_url[str(value)] = identity

        local_podcast_ids = tuple(dict.fromkeys(podcast_ids_by_collection.values()))
        if local_podcast_ids:
            placeholders = ",".join("?" for _ in local_podcast_ids)
            with self.database.connect() as connection:
                local_episode_rows = connection.execute(
                    f"""
                    SELECT id, podcast_id, title
                    FROM episodes
                    WHERE podcast_id IN ({placeholders})
                    """,  # noqa: S608 - placeholders are generated from values
                    local_podcast_ids,
                ).fetchall()
            for row in local_episode_rows:
                title_identity = self._title_identity(row["title"])
                episode_by_title[(int(row["podcast_id"]), title_identity)] = (
                    int(row["id"]),
                    int(row["podcast_id"]),
                )

        for item in episodes:
            identity = episode_by_url.get(str(item.get("enclosure_url") or ""))
            if identity is None:
                identity = episode_by_url.get(str(item.get("apple_url") or ""))
            mapped_podcast_id = podcast_ids_by_collection.get(str(item.get("collection_id") or ""))
            if identity is None and mapped_podcast_id is not None:
                title_identity = self._title_identity(item.get("title"))
                identity = episode_by_title.get((mapped_podcast_id, title_identity))
            item["episode_id"] = identity[0] if identity else None
            item["podcast_id"] = identity[1] if identity else mapped_podcast_id
            item["source_provider"] = "apple"
            item["catalog_status"] = "directory"
        return payload


__all__ = ["AppleDirectoryError", "AppleSearchService"]
