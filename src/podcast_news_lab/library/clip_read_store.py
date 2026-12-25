"""Read-only Clip cards with chronologically ordered source excerpts."""

from __future__ import annotations

from typing import Any

from podcast_news_lab.accounts.actor import current_user_id, without_owner
from podcast_news_lab.db import Database
from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate


class ClipReadStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def list(self, *, limit: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            return self.read(connection, limit=limit)

    @staticmethod
    def read(
        connection: Any, *, limit: int = -1, list_id: int | None = None, clip_id: str | None = None
    ) -> list[dict[str, Any]]:
        rows = connection.execute(
            """
            SELECT c.*, e.title AS episode_title, p.title AS podcast_title, p.id AS podcast_id,
                   e.image_url AS episode_image_url, p.image_url AS podcast_image_url,
                   membership.list_id, membership.updated_at AS added_at, lists.name AS list_name
            FROM clips c
            JOIN episodes e ON e.id=c.episode_id
            JOIN podcasts p ON p.id=e.podcast_id
            LEFT JOIN clip_list_memberships membership ON membership.clip_id=c.id
            LEFT JOIN user_lists lists ON lists.id=membership.list_id
            WHERE c.user_id=?
              AND (? IS NULL OR membership.list_id=?)
              AND (? IS NULL OR c.id=?)
                ORDER BY c.created_at DESC, c.id DESC LIMIT ?
            """,
            (current_user_id(), list_id, list_id, clip_id, clip_id, limit),
        ).fetchall()
        if not rows:
            return []
        # One bounded query for all visible clips, avoiding a request per card.
        placeholders = ",".join("?" for _ in rows)
        segments = connection.execute(
            f"""
            SELECT c.id AS clip_id, s.text, s.speaker
            FROM clips c JOIN segments s ON s.episode_id=c.episode_id
            WHERE c.id IN ({placeholders})
              AND s.end_seconds > c.start_seconds
              AND s.start_seconds < c.end_seconds
            ORDER BY c.id, s.start_seconds, s.end_seconds, s.id
            """,
            tuple(row["id"] for row in rows),
        ).fetchall()
        excerpts: dict[str, list[str]] = {}
        for segment in segments:
            value = str(segment["text"]).strip()
            if value:
                excerpts.setdefault(segment["clip_id"], []).append(value)
        # Display projection only: keep immutable source segments and speaker metadata intact.
        return [
            {
                **without_owner(row),
                "excerpt": normalize_cleanup_candidate(" ".join(excerpts.get(row["id"], []))),
            }
            for row in rows
        ]
