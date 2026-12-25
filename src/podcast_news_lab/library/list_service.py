"""Application service for user lists and their resource memberships."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id, without_owner
from podcast_news_lab.db import Database
from podcast_news_lab.library.clip_read_store import ClipReadStore
from podcast_news_lab.library.list_identity_store import ListIdentityStore


class ListNotFound(LookupError):
    """Raised when a user list does not exist."""


class ListResourceNotFound(LookupError):
    """Raised when an episode or podcast targeted by a membership is missing."""

    def __init__(self, resource: str) -> None:
        self.resource = resource
        super().__init__(resource)


class ListBadRequest(ValueError):
    """Raised when a list payload is invalid."""


class ListConflict(RuntimeError):
    """Raised when a list name conflicts with an existing list."""


class ListService:
    """Own list persistence and membership projections without HTTP concerns."""

    def __init__(
        self,
        database: Database,
        *,
        now,
        plain_text,
        truncate_text,
        corrected_available: Callable[[int], bool] | None = None,
        corrected_file_exists: Callable[..., bool] | None = None,
    ) -> None:
        self.database = database
        self.now = now
        self.plain_text = plain_text
        self.corrected_available = corrected_available
        self.corrected_file_exists = corrected_file_exists
        self.truncate_text = truncate_text

    @staticmethod
    def _normalized_name(name: str) -> str:
        normalized = " ".join(name.split())
        if not normalized:
            raise ListBadRequest("List name is required")
        return normalized

    def _detail(self, connection: Any, list_id: int) -> dict[str, Any]:
        user_id = current_user_id()
        item = connection.execute(
            """
            SELECT l.*, COUNT(us.episode_id) AS episode_count,
                   (SELECT COUNT(*) FROM podcast_list_memberships membership
                    WHERE membership.list_id=l.id) AS podcast_count
            FROM user_lists l
            LEFT JOIN user_episode_state us ON us.list_name=l.name AND us.user_id=l.user_id
                AND COALESCE(l.kind,'episodes')='episodes'
            WHERE l.id=? AND l.user_id=?
            GROUP BY l.id
            """,
            (list_id, user_id),
        ).fetchone()
        if item is None:
            raise ListNotFound
        episode_rows = connection.execute(
            """
            SELECT e.id, e.podcast_id, e.title, e.published_at, e.description,
                   e.duration_seconds, p.title AS podcast_title,
                   p.image_url AS podcast_image_url,
                       e.image_url AS episode_image_url,
                   COALESCE(us.starred, 0) AS starred,
                   COALESCE(us.completed, 0) AS completed,
                   COALESCE(us.is_read, 0) AS is_read,
                   EXISTS (
                       SELECT 1 FROM ai_runs reading_run WHERE reading_run.episode_id=e.id
                       AND reading_run.task IN ('knowledge', 'knowledge.reduce')
                       AND reading_run.status='SUCCEEDED'
                   ) AS knowledge_ready,
                   COALESCE(us.queued, 0) AS queued,
                   COALESCE(us.play_position_seconds, 0) AS play_position_seconds,
                   CASE WHEN c.status='succeeded' THEN 'succeeded' ELSE 'missing' END
                       AS transcript_status,
                   c.path AS _corrected_path,
                   c.status AS _corrected_status,
                   cai.path AS _ai_corrected_path,
                   cai.status AS _ai_corrected_status
            FROM user_episode_state us
            JOIN episodes e ON e.id=us.episode_id
            JOIN podcasts p ON p.id=e.podcast_id
            LEFT JOIN artifacts c ON c.episode_id=e.id AND c.kind='transcript_corrected'
            LEFT JOIN artifacts cai ON cai.episode_id=e.id AND cai.kind='transcript_corrected_ai'
            WHERE us.user_id=? AND us.list_name=?
            ORDER BY us.updated_at DESC, e.published_at DESC, e.id DESC
            """,
            (user_id, item["name"] if item["kind"] in (None, "episodes") else None),
        ).fetchall()
        podcast_rows = connection.execute(
            """
            SELECT p.id, p.title, p.author, p.description, p.image_url,
                   p.feed_url, p.resolved_at, membership.updated_at, membership.list_id,
                   COALESCE(ps.starred, 0) AS starred,
                   COALESCE(ps.following, 1) AS following,
                   (SELECT COUNT(*) FROM episodes pe WHERE pe.podcast_id=p.id) AS episode_count,
                   (SELECT MAX(pe.published_at) FROM episodes pe
                    WHERE pe.podcast_id=p.id) AS latest_published_at,
                   (SELECT name FROM user_lists WHERE id=membership.list_id) AS list_name
            FROM podcast_list_memberships membership
            JOIN podcasts p ON p.id=membership.podcast_id
            LEFT JOIN user_podcast_state ps
              ON ps.podcast_id=p.id AND ps.user_id=membership.user_id
            WHERE membership.list_id=? AND membership.user_id=?
            ORDER BY membership.updated_at DESC, p.id DESC
            """,
            (list_id, user_id),
        ).fetchall()
        internal_episode_keys = {
            "knowledge_ready",
            "_corrected_path",
            "_corrected_status",
            "_ai_corrected_path",
            "_ai_corrected_status",
        }
        return {
            **without_owner(item),
            "clip_count": ListIdentityStore.clip_counts(connection).get(list_id, 0),
            "clips": ClipReadStore.read(connection, list_id=list_id),
            "podcasts": [dict(row) for row in podcast_rows],
            "episodes": [
                {
                    **{
                        key: value
                        for key, value in dict(row).items()
                        if key not in internal_episode_keys
                    },
                    "workspace_ready": (
                        False
                        if not row["knowledge_ready"]
                        else (
                            self.corrected_file_exists(
                                int(row["id"]),
                                corrected_path=row["_corrected_path"],
                                corrected_status=row["_corrected_status"],
                                ai_corrected_path=row["_ai_corrected_path"],
                                ai_corrected_status=row["_ai_corrected_status"],
                            )
                            if self.corrected_file_exists is not None
                            else (
                                self.corrected_available(int(row["id"]))
                                if self.corrected_available
                                else row["transcript_status"] == "succeeded"
                            )
                        )
                    ),
                    "description": self.truncate_text(
                        self.plain_text(row["description"]),
                        320,
                    ),
                }
                for row in episode_rows
            ],
        }

    def detail(self, list_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            return self._detail(connection, list_id)

    def list_all(self) -> list[dict[str, Any]]:
        user_id = current_user_id()
        with self.database.connect() as connection:
            connection.execute(
                """
                INSERT OR IGNORE INTO user_lists(user_id, name, description, created_at, updated_at)
                SELECT DISTINCT user_id, list_name, NULL, updated_at, updated_at
                FROM user_episode_state
                WHERE user_id=? AND list_name IS NOT NULL AND TRIM(list_name) != ''
                """,
                (user_id,),
            )
            lists = connection.execute(
                """
                SELECT l.*, COUNT(us.episode_id) AS episode_count,
                       (SELECT COUNT(*) FROM podcast_list_memberships membership
                        WHERE membership.list_id=l.id) AS podcast_count
                FROM user_lists l
                LEFT JOIN user_episode_state us ON us.list_name=l.name AND us.user_id=l.user_id
                    AND COALESCE(l.kind,'episodes')='episodes'
                WHERE l.user_id=?
                GROUP BY l.id
                ORDER BY l.updated_at DESC, l.id DESC
                """,
                (user_id,),
            ).fetchall()
            result: list[dict[str, Any]] = []
            clip_counts = ListIdentityStore.clip_counts(connection)
            for item in lists:
                episode_rows = connection.execute(
                    """
                    SELECT e.id, e.title, e.published_at, e.duration_seconds,
                           p.title AS podcast_title, p.image_url AS podcast_image_url,
                       e.image_url AS episode_image_url
                    FROM user_episode_state us
                    JOIN episodes e ON e.id=us.episode_id
                    JOIN podcasts p ON p.id=e.podcast_id
                    WHERE us.user_id=? AND us.list_name=?
                    ORDER BY us.updated_at DESC
                    LIMIT 8
                    """,
                    (user_id, item["name"] if item["kind"] in (None, "episodes") else None),
                ).fetchall()
                result.append(
                    {
                        **without_owner(item),
                        "clip_count": clip_counts.get(item["id"], 0),
                        "preview_images": ListIdentityStore.preview_images(connection, item),
                        "preview_images_by_kind": {
                            kind: ListIdentityStore.preview_images(connection, item, kind=kind)
                            for kind in ("episodes", "podcasts", "clips")
                        },
                        "episodes": [dict(row) for row in episode_rows],
                    }
                )
        return result

    def create(
        self,
        *,
        name: str,
        description: str | None,
        kind: str | None = None,
        icon: str = "list-music",
    ) -> dict[str, Any]:
        normalized = self._normalized_name(name)
        timestamp = self.now()
        try:
            with self.database.connect() as connection:
                row = ListIdentityStore.create(
                    connection,
                    name=normalized,
                    description=description,
                    kind=kind,
                    icon=icon,
                    timestamp=timestamp,
                )
        except sqlite3.IntegrityError as exc:
            raise ListConflict from exc
        assert row is not None
        return {**without_owner(row), "episode_count": 0, "episodes": []}

    def update(
        self, list_id: int, *, name: str, description: str | None, icon: str | None = None
    ) -> dict[str, Any]:
        normalized = self._normalized_name(name)
        try:
            with self.database.connect() as connection:
                existing = connection.execute(
                    "SELECT * FROM user_lists WHERE id=? AND user_id=?",
                    (list_id, current_user_id()),
                ).fetchone()
                if existing is None:
                    raise ListNotFound
                timestamp = self.now()
                ListIdentityStore.update(
                    connection,
                    existing=existing,
                    name=normalized,
                    description=description,
                    icon=icon,
                    timestamp=timestamp,
                )
                return self._detail(connection, list_id)
        except sqlite3.IntegrityError as exc:
            raise ListConflict from exc

    def add_episode(self, list_id: int, episode_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            ListIdentityStore.require_kind(connection, "episodes", list_id=list_id)
            if (
                connection.execute("SELECT id FROM episodes WHERE id=?", (episode_id,)).fetchone()
                is None
            ):
                raise ListResourceNotFound("Episode")
            item = connection.execute(
                "SELECT * FROM user_lists WHERE id=? AND user_id=?", (list_id, current_user_id())
            ).fetchone()
            if item is None:
                raise ListNotFound
            timestamp = self.now()
            connection.execute(
                """
                INSERT INTO user_episode_state(
                    user_id, episode_id, starred, completed, queued, queue_position,
                    list_name, play_position_seconds, updated_at
                ) VALUES (?, ?, 0, 0, 0, NULL, ?, 0, ?)
                ON CONFLICT(user_id, episode_id) DO UPDATE SET
                    list_name=excluded.list_name,
                    in_library=MAX(user_episode_state.in_library, ?),
                    updated_at=excluded.updated_at
                """,
                (
                    current_user_id(),
                    episode_id,
                    item["name"],
                    timestamp,
                    # Listing an episode keeps it in a hosted user's library.
                    1 if current_actor().hosted else 0,
                ),
            )
            connection.execute(
                "UPDATE user_lists SET updated_at=? WHERE id=?", (timestamp, list_id)
            )
            return self._detail(connection, list_id)

    def add_podcast(self, list_id: int, podcast_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            ListIdentityStore.require_kind(connection, "podcasts", list_id=list_id)
            if (
                connection.execute(
                    "SELECT id FROM user_lists WHERE id=? AND user_id=?",
                    (list_id, current_user_id()),
                ).fetchone()
                is None
            ):
                raise ListNotFound
            if (
                connection.execute("SELECT id FROM podcasts WHERE id=?", (podcast_id,)).fetchone()
                is None
            ):
                raise ListResourceNotFound("Podcast")
            timestamp = self.now()
            connection.execute(
                """
                INSERT INTO podcast_list_memberships(
                    user_id, podcast_id, list_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id, podcast_id) DO UPDATE SET
                    list_id=excluded.list_id,
                    updated_at=excluded.updated_at
                """,
                (current_user_id(), podcast_id, list_id, timestamp, timestamp),
            )
            connection.execute(
                "UPDATE user_lists SET updated_at=? WHERE id=?", (timestamp, list_id)
            )
            return self._detail(connection, list_id)

    def remove_podcast(self, podcast_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            if (
                connection.execute("SELECT id FROM podcasts WHERE id=?", (podcast_id,)).fetchone()
                is None
            ):
                raise ListResourceNotFound("Podcast")
            connection.execute(
                "DELETE FROM podcast_list_memberships WHERE user_id=? AND podcast_id=?",
                (current_user_id(), podcast_id),
            )
        return {"podcast_id": podcast_id, "list_id": None, "list_name": None}

    def remove_episode(self, list_id: int, episode_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            ListIdentityStore.require_kind(connection, "episodes", list_id=list_id)
            item = connection.execute(
                "SELECT * FROM user_lists WHERE id=? AND user_id=?", (list_id, current_user_id())
            ).fetchone()
            if item is None:
                raise ListNotFound
            if (
                connection.execute("SELECT id FROM episodes WHERE id=?", (episode_id,)).fetchone()
                is None
            ):
                raise ListResourceNotFound("Episode")
            timestamp = self.now()
            connection.execute(
                """
                UPDATE user_episode_state SET list_name=NULL, updated_at=?
                WHERE user_id=? AND episode_id=? AND list_name=?
                """,
                (timestamp, current_user_id(), episode_id, item["name"]),
            )
            connection.execute(
                "UPDATE user_lists SET updated_at=? WHERE id=?", (timestamp, list_id)
            )
            return self._detail(connection, list_id)

    def delete(self, list_id: int) -> dict[str, int]:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM user_lists WHERE id=? AND user_id=?", (list_id, current_user_id())
            ).fetchone()
            if row is None:
                raise ListNotFound
            connection.execute(
                """
                UPDATE user_episode_state SET list_name=NULL, updated_at=?
                WHERE user_id=? AND list_name=?
                """,
                (
                    self.now(),
                    current_user_id(),
                    row["name"] if row["kind"] in (None, "episodes") else None,
                ),
            )
            connection.execute(
                "DELETE FROM user_lists WHERE id=? AND user_id=?", (list_id, current_user_id())
            )
        return {"deleted": list_id}
