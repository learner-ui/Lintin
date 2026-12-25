"""Application service for podcast detail and user state."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database


class PodcastNotFound(LookupError):
    """Raised when a podcast id does not exist."""


class PodcastService:
    """Own podcast read projections and follow/star state persistence."""

    def __init__(self, database: Database, *, now: Callable[[], str]) -> None:
        self.database = database
        self.now = now

    def detail(self, podcast_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            podcast = connection.execute(
                """
                SELECT p.*, COALESCE(state.starred, 0) AS starred,
                       COALESCE(state.notifications_enabled, 0) AS notifications_enabled,
                       COALESCE(state.following, 0) AS following,
                       membership.list_id AS list_id, lists.name AS list_name
                FROM podcasts p
                LEFT JOIN user_podcast_state state
                  ON state.podcast_id=p.id AND state.user_id=?
                LEFT JOIN podcast_list_memberships membership
                  ON membership.podcast_id=p.id AND membership.user_id=?
                LEFT JOIN user_lists lists ON lists.id=membership.list_id
                WHERE p.id=?
                """,
                (current_user_id(), current_user_id(), podcast_id),
            ).fetchone()
            if podcast is None:
                raise PodcastNotFound
            counts = connection.execute(
                """
                SELECT COUNT(DISTINCT episode.id) AS episodes,
                       MAX(episode.published_at) AS latest_published_at,
                       COUNT(DISTINCT CASE WHEN corpus.slug='library'
                                          THEN episode.id END) AS library_episodes,
                       COUNT(DISTINCT CASE WHEN corpus.slug='public'
                                          THEN episode.id END) AS public_episodes
                FROM episodes episode
                LEFT JOIN corpus_episode_memberships membership
                  ON membership.episode_id=episode.id
                LEFT JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                WHERE episode.podcast_id=?
                """,
                (podcast_id,),
            ).fetchone()
        count_payload = dict(counts)
        count_payload["in_library"] = int(count_payload["library_episodes"] or 0) > 0
        count_payload["in_public"] = int(count_payload["public_episodes"] or 0) > 0
        podcast_payload = dict(podcast)
        podcast_payload.pop("raw_lookup_json", None)
        return {**podcast_payload, **count_payload}

    def update_state(
        self,
        podcast_id: int,
        *,
        starred: bool | None,
        notifications_enabled: bool | None,
        following: bool | None,
    ) -> dict[str, Any]:
        with self.database.connect() as connection:
            if (
                connection.execute("SELECT id FROM podcasts WHERE id=?", (podcast_id,)).fetchone()
                is None
            ):
                raise PodcastNotFound
            current = connection.execute(
                "SELECT * FROM user_podcast_state WHERE user_id=? AND podcast_id=?",
                (current_user_id(), podcast_id),
            ).fetchone()
            current_values: Mapping[str, Any] = dict(current) if current is not None else {}
            next_starred = bool(current_values.get("starred", False))
            next_notifications = bool(current_values.get("notifications_enabled", False))
            next_following = bool(current_values.get("following", False))
            if starred is not None:
                next_starred = starred
            if notifications_enabled is not None:
                next_notifications = notifications_enabled
            if following is not None:
                next_following = following
            connection.execute(
                """
                INSERT INTO user_podcast_state(
                    user_id, podcast_id, starred, notifications_enabled, following, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, podcast_id) DO UPDATE SET
                    starred=excluded.starred,
                    notifications_enabled=excluded.notifications_enabled,
                    following=excluded.following,
                    updated_at=excluded.updated_at
                """,
                (
                    current_user_id(),
                    podcast_id,
                    next_starred,
                    next_notifications,
                    next_following,
                    self.now(),
                ),
            )
        return self.detail(podcast_id)
