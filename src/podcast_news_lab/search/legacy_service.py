"""Application service for legacy library search projections."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.visibility import visible_episode_sql
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.podcast_identity import normalize_text
from podcast_news_lab.discovery.podcast_identity_store import PodcastIdentityStore
from podcast_news_lab.discovery.popularity_store import PodcastPopularityStore
from podcast_news_lab.discovery.search_popularity import PodcastPopularity


class LegacySearchService:
    """Build the existing global-search response without owning retrieval logic."""

    def __init__(
        self,
        database: Database,
        *,
        search_segments: Callable[[str, int, int | None], list[dict[str, Any]]],
        plain_text: Callable[[str | None], str],
        truncate_text: Callable[[str, int], str],
    ) -> None:
        self.database = database
        self.search_segments = search_segments
        self.plain_text = plain_text
        self.truncate_text = truncate_text
        self.popularity = PodcastPopularity(PodcastPopularityStore(database))

    def transcripts(
        self,
        *,
        query: str,
        episode_id: int | None,
        limit: int,
    ) -> list[dict[str, Any]]:
        return self.search_segments(query, limit, episode_id)

    def global_search(self, *, query: str, limit: int) -> dict[str, Any]:
        """Episodes match on their own title and show notes, like the reference search: a
        show's name or an episode's transcript never makes an episode a result."""
        uid = int(current_user_id())  # session-derived integer, never request input
        cleaned = " ".join(query.split())
        like = f"%{cleaned}%"
        with self.database.connect() as connection:
            episode_rows = connection.execute(
                f"""
                WITH matched AS (
                    SELECT e.id,
                           ROW_NUMBER() OVER (
                               ORDER BY CASE WHEN e.title LIKE ? THEN 0 ELSE 1 END,
                                        e.published_at DESC, e.id DESC
                           ) AS match_ord
                    FROM episodes e
                    LEFT JOIN episode_shownotes_sources notes ON notes.episode_id=e.id
                    WHERE (e.title LIKE ? OR COALESCE(e.description, '') LIKE ?
                           OR COALESCE(notes.shownotes_html, '') LIKE ?)
                      AND {visible_episode_sql("e.id", uid)}
                    ORDER BY CASE WHEN e.title LIKE ? THEN 0 ELSE 1 END,
                             e.published_at DESC, e.id DESC
                    LIMIT ?
                )
                SELECT e.id, e.podcast_id, e.title, e.published_at,
                       COALESCE(notes.shownotes_html, e.description) AS description,
                       e.duration_seconds, p.title AS podcast_title,
                       p.image_url AS podcast_image_url,
                       COALESCE(us.completed, 0) AS completed,
                       CASE WHEN EXISTS (
                           SELECT 1 FROM artifacts a
                           WHERE a.episode_id=e.id
                             AND a.kind='transcript_corrected'
                             AND a.status='succeeded'
                       ) THEN 'succeeded' ELSE 'missing' END AS transcript_status
                FROM matched
                CROSS JOIN episodes e ON e.id=matched.id
                JOIN podcasts p ON p.id=e.podcast_id
                LEFT JOIN episode_shownotes_sources notes ON notes.episode_id=e.id
                LEFT JOIN user_episode_state us ON us.episode_id=e.id AND us.user_id={uid}
                ORDER BY matched.match_ord
                """,
                (like, like, like, like, like, limit),
            ).fetchall()
            podcast_rows = connection.execute(
                """
                SELECT p.id, p.title, p.author, p.description, p.image_url,
                       COUNT(e.id) AS episode_count,
                       MAX(e.published_at) AS latest_published_at
                FROM podcasts p
                LEFT JOIN episodes e ON e.podcast_id=p.id
                WHERE p.title LIKE ? OR COALESCE(p.author, '') LIKE ?
                      OR COALESCE(p.description, '') LIKE ?
                GROUP BY p.id
                ORDER BY CASE WHEN p.title LIKE ? THEN 0 ELSE 1 END,
                         latest_published_at DESC, p.id DESC
                LIMIT ?
                """,
                (like, like, like, like, limit),
            ).fetchall()

        episode_rows_by_id = {int(row["id"]): row for row in episode_rows}
        # A show reached through its RSS feed and a Xiaoyuzhou page is one result (ADR 0002).
        aliases = PodcastIdentityStore(self.database).aliases(
            [int(row["id"]) for row in podcast_rows]
            + [int(row["podcast_id"]) for row in episode_rows]
        )
        podcast_rows = _one_card_per_show(podcast_rows, aliases)
        # Orders equally relevant shows in the shared ranking (average plays, xyzrank).
        play_counts = self.popularity.play_counts(
            [(row["title"], row["author"]) for row in podcast_rows]
        )
        ordered_episode_ids = _one_result_per_episode(
            [int(row["id"]) for row in episode_rows], episode_rows_by_id, aliases, {}
        )
        return {
            "query": cleaned,
            "episodes": [
                {
                    **dict(episode_rows_by_id[episode_id]),
                    # The show notes around the first match, as the result card shows them.
                    "description": excerpt_around(
                        self.plain_text(episode_rows_by_id[episode_id]["description"]),
                        cleaned,
                        320,
                    ),
                    "match_excerpt": None,
                }
                for episode_id in ordered_episode_ids
            ],
            "podcasts": [
                {
                    **dict(row),
                    "description": self.truncate_text(
                        self.plain_text(row["description"]),
                        220,
                    ),
                    "popularity": plays,
                }
                for row, plays in zip(podcast_rows, play_counts, strict=True)
            ],
            "transcripts": [],
            "counts": {
                "episodes": len(ordered_episode_ids),
                "podcasts": len(podcast_rows),
                "transcripts": 0,
            },
        }


def excerpt_around(text: str, query: str, limit: int) -> str:
    """Up to `limit` characters of `text` that show the first match of `query`."""
    text = " ".join(text.split())
    index = text.casefold().find(query.casefold()) if query else -1
    if len(text) <= limit:
        return text
    start = 0 if index < 0 else max(0, min(index - 40, len(text) - limit))
    window = text[start : start + limit]
    return ("…" if start else "") + window + ("…" if start + limit < len(text) else "")


def _one_card_per_show(rows: list[Any], aliases: dict[int, int]) -> list[Any]:
    by_id = {int(row["id"]): row for row in rows}
    shown: set[int] = set()
    cards = []
    for row in rows:
        show = aliases.get(int(row["id"]), int(row["id"]))
        if show not in shown:
            shown.add(show)
            cards.append(by_id.get(show, row))
    return cards


def _one_result_per_episode(
    episode_ids: list[int],
    rows: dict[int, Any],
    aliases: dict[int, int],
    excerpts: dict[int, str],
) -> list[int]:
    """The same episode under two records of one show is listed once: the processed copy
    first, otherwise the show's canonical record (which carries its follow state)."""

    def preference(episode_id: int) -> tuple[bool, bool]:
        row = rows[episode_id]
        podcast_id = int(row["podcast_id"])
        return (
            row["transcript_status"] != "succeeded",
            aliases.get(podcast_id, podcast_id) != podcast_id,
        )

    chosen: dict[object, int] = {}
    for episode_id in episode_ids:
        row = rows[episode_id]
        podcast_id = int(row["podcast_id"])
        title = normalize_text(row["title"])
        key: object = (aliases.get(podcast_id, podcast_id), title) if title else episode_id
        current = chosen.get(key)
        if current is None:
            chosen[key] = episode_id
        elif preference(episode_id) < preference(current):
            chosen[key] = episode_id
            if current in excerpts:
                excerpts.setdefault(episode_id, excerpts[current])
    return list(chosen.values())
