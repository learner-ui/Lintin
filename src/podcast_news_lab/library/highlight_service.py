"""Application service for transcript highlights."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id, without_owner


class HighlightBadRequest(ValueError):
    """Raised when a highlight's time range is invalid."""


class HighlightNotFound(LookupError):
    """Raised when a highlight cannot be found for deletion."""


class HighlightService:
    """Persist and query highlight records without owning HTTP concerns."""

    def __init__(
        self,
        database: Any,
        *,
        episode_loader: Callable[[int], Mapping[str, Any]],
        now: Callable[[], str],
    ) -> None:
        self.database = database
        self.episode_loader = episode_loader
        self.now = now

    def create(
        self,
        *,
        episode_id: int,
        start_seconds: float | None,
        end_seconds: float | None,
        selected_text: str,
        note: str | None,
    ) -> dict[str, Any]:
        self.episode_loader(episode_id)
        if (
            start_seconds is not None
            and end_seconds is not None
            and end_seconds <= start_seconds
        ):
            raise HighlightBadRequest("Highlight end must be after start")
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                INSERT INTO highlights(
                    user_id, episode_id, start_seconds, end_seconds, selected_text, note,
                    created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    current_user_id(),
                    episode_id,
                    start_seconds,
                    end_seconds,
                    selected_text,
                    note,
                    self.now(),
                ),
            )
            row = connection.execute(
                "SELECT * FROM highlights WHERE id=?", (cursor.lastrowid,)
            ).fetchone()
        assert row is not None
        return without_owner(row)

    def list(self, *, limit: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT h.*, e.title AS episode_title, p.title AS podcast_title,
                       p.image_url AS podcast_image_url
                FROM highlights h
                JOIN episodes e ON e.id=h.episode_id
                JOIN podcasts p ON p.id=e.podcast_id
                WHERE h.user_id=?
                ORDER BY h.created_at DESC
                LIMIT ?
                """,
                (current_user_id(), limit),
            ).fetchall()
        return [without_owner(row) for row in rows]

    def delete(self, highlight_id: int) -> dict[str, int]:
        with self.database.connect() as connection:
            cursor = connection.execute(
                "DELETE FROM highlights WHERE id=? AND user_id=?", (highlight_id, current_user_id())
            )
        if cursor.rowcount == 0:
            raise HighlightNotFound
        return {"deleted": highlight_id}
