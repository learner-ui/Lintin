"""Transactional identity writes for personal Lists, preserving legacy memberships."""

from typing import Any

from podcast_news_lab.accounts.actor import current_user_id


class ListKindMismatch(ValueError):
    """A typed list cannot accept a different resource kind."""


class ListIdentityStore:
    @staticmethod
    def preview_images(connection: Any, item: Any, *, kind: str | None = None) -> list[str]:
        resource_kind = kind or item["kind"]
        if resource_kind == "podcasts":
            query = """SELECT p.image_url AS image FROM podcast_list_memberships m
                JOIN podcasts p ON p.id=m.podcast_id WHERE m.list_id=?
                ORDER BY m.updated_at DESC LIMIT 4"""
            key = item["id"]
        elif resource_kind == "clips":
            query = """SELECT COALESCE(e.image_url,p.image_url) AS image
                FROM clip_list_memberships m JOIN clips c ON c.id=m.clip_id
                JOIN episodes e ON e.id=c.episode_id JOIN podcasts p ON p.id=e.podcast_id
                WHERE m.list_id=? ORDER BY c.created_at DESC LIMIT 4"""
            key = item["id"]
        else:
            if item["kind"] not in (None, "episodes"):
                return []
            query = """SELECT COALESCE(e.image_url,p.image_url) AS image
                FROM user_episode_state s JOIN episodes e ON e.id=s.episode_id
                JOIN podcasts p ON p.id=e.podcast_id WHERE s.list_name=? AND s.user_id=?
                ORDER BY s.updated_at DESC LIMIT 4"""
            return [
                row["image"]
                for row in connection.execute(query, (item["name"], current_user_id()))
                if row["image"]
            ]
        return [row["image"] for row in connection.execute(query, (key,)) if row["image"]]

    @staticmethod
    def require_kind(
        connection: Any, kind: str, *, list_id: int | None = None, name: str | None = None
    ) -> None:
        row = connection.execute(
            "SELECT kind FROM user_lists WHERE id=? AND user_id=?"
            if list_id is not None
            else """SELECT kind FROM user_lists WHERE name=? AND user_id=?
                ORDER BY COALESCE(kind,'episodes')='episodes' DESC""",
            (list_id if list_id is not None else name, current_user_id()),
        ).fetchone()
        # Null kind is an existing mixed-resource list, retained for compatibility.
        if row is not None and row["kind"] is not None and row["kind"] != kind:
            raise ListKindMismatch(f"This list accepts {row['kind']}, not {kind}")

    @staticmethod
    def clip_counts(connection: Any) -> dict[int, int]:
        return dict(
            connection.execute(
                """SELECT m.list_id, COUNT(*) FROM clip_list_memberships m
                JOIN clips c ON c.id=m.clip_id WHERE c.user_id=? GROUP BY m.list_id""",
                (current_user_id(),),
            ).fetchall()
        )

    @staticmethod
    def create(
        connection: Any,
        *,
        name: str,
        description: str | None,
        kind: str | None,
        icon: str,
        timestamp: str,
    ) -> dict[str, Any]:
        cursor = connection.execute(
            """INSERT INTO user_lists(user_id,name,description,kind,icon,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?)""",
            (current_user_id(), name, description, kind, icon, timestamp, timestamp),
        )
        return dict(
            connection.execute(
                "SELECT * FROM user_lists WHERE id=?", (cursor.lastrowid,)
            ).fetchone()
        )

    @staticmethod
    def update(
        connection: Any,
        *,
        existing: Any,
        name: str,
        description: str | None,
        icon: str | None,
        timestamp: str,
    ) -> None:
        if existing["name"] != name and existing["kind"] in (None, "episodes"):
            connection.execute(
                """UPDATE user_episode_state SET list_name=?,updated_at=?
                WHERE list_name=? AND user_id=?""",
                (name, timestamp, existing["name"], current_user_id()),
            )
        connection.execute(
            "UPDATE user_lists SET name=?,description=?,icon=?,updated_at=? WHERE id=?",
            (name, description, icon or existing["icon"], timestamp, existing["id"]),
        )
