"""The enlarged view of a search result: title, cover and the full show notes text."""

from __future__ import annotations

from typing import Any, Literal

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.visibility import visible_episode_sql
from podcast_news_lab.db import Database
from podcast_news_lab.presentation.episode_text import paragraph_text

PREVIEW_DESCRIPTION_LIMIT = 8000


class SearchPreviewNotFound(LookupError):
    """The episode or podcast does not exist or is not visible to this user."""


class SearchPreviewService:
    def __init__(self, database: Database) -> None:
        self.database = database

    def preview(self, kind: Literal["episode", "podcast"], item_id: int) -> dict[str, Any]:
        """Everything the result card's enlarged view shows: the full show notes text."""
        uid = int(current_user_id())  # session-derived integer, never request input
        with self.database.connect() as connection:
            if kind == "episode":
                row = connection.execute(
                    f"""
                    SELECT e.title, p.title AS subtitle, p.image_url,
                           COALESCE(notes.shownotes_html, e.description) AS description
                    FROM episodes e
                    JOIN podcasts p ON p.id=e.podcast_id
                    LEFT JOIN episode_shownotes_sources notes ON notes.episode_id=e.id
                    WHERE e.id=? AND {visible_episode_sql("e.id", uid)}
                    """,
                    (item_id,),
                ).fetchone()
            else:
                row = connection.execute(
                    "SELECT title, NULL AS subtitle, image_url, description FROM podcasts "
                    "WHERE id=?",
                    (item_id,),
                ).fetchone()
        if row is None:
            raise SearchPreviewNotFound(f"{kind} {item_id} not found")
        return {
            "kind": kind,
            "id": item_id,
            "title": row["title"],
            "subtitle": row["subtitle"],
            "image_url": row["image_url"],
            "description": paragraph_text(row["description"])[:PREVIEW_DESCRIPTION_LIMIT],
        }
