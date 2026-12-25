"""Filter public discovery results using declared feed language, never geography."""

from __future__ import annotations

from typing import TypeVar

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.contracts import DiscoveryEpisode, DiscoveryPodcast

DiscoveryItem = TypeVar("DiscoveryItem", DiscoveryEpisode, DiscoveryPodcast)


class DiscoveryLanguageStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def filter(
        self, items: tuple[DiscoveryItem, ...], language: str | None
    ) -> tuple[DiscoveryItem, ...]:
        if not language or language == "all" or not items:
            return items
        ids = tuple(
            item.podcast_id if isinstance(item, DiscoveryEpisode) else item.id for item in items
        )
        placeholders = ",".join("?" for _ in ids)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"SELECT id FROM podcasts WHERE id IN ({placeholders}) "
                "AND (lower(language)=? OR lower(language) LIKE ?)",
                (*ids, language, f"{language}-%"),
            ).fetchall()
        matching = {row["id"] for row in rows}
        return tuple(
            item
            for item in items
            if (item.podcast_id if isinstance(item, DiscoveryEpisode) else item.id) in matching
        )
