"""SQLite persistence for public podcast popularity (migration 054)."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable, Sequence

from podcast_news_lab.db import Database


class PodcastPopularityStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def replace(
        self,
        provider: str,
        rows: Sequence[tuple[str, str, str, str | None, int, float | None]],
        *,
        fetched_at: str,
    ) -> None:
        """Swap in a complete list: (external_id, name, name_key, authors, rank, plays)."""
        with self.database.transaction() as connection:
            connection.execute("DELETE FROM podcast_popularity WHERE provider=?", (provider,))
            connection.executemany(
                """
                INSERT OR REPLACE INTO podcast_popularity (
                    provider, external_id, name, name_key, authors, rank, avg_play_count,
                    fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [(provider, *row, fetched_at) for row in rows],
            )

    def fetched_at(self, provider: str) -> str | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT MAX(fetched_at) FROM podcast_popularity WHERE provider=?", (provider,)
            ).fetchone()
        return row[0] if row else None

    def by_name(self, name_keys: Iterable[str]) -> dict[str, list[sqlite3.Row]]:
        keys = sorted({key for key in name_keys if key})
        found: dict[str, list[sqlite3.Row]] = {}
        with self.database.connect() as connection:
            for start in range(0, len(keys), 500):
                chunk = keys[start : start + 500]
                placeholders = ",".join("?" for _ in chunk)
                for row in connection.execute(
                    f"""
                    SELECT name_key, authors, avg_play_count FROM podcast_popularity
                    WHERE name_key IN ({placeholders}) AND avg_play_count IS NOT NULL
                    """,  # noqa: S608 - placeholders are generated from values
                    chunk,
                ):
                    found.setdefault(str(row["name_key"]), []).append(row)
        return found
