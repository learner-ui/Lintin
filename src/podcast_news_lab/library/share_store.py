"""Revocable local list links, separate from list identity and private state."""

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database


class LibraryShareStore:
    def __init__(self, database: Database, resource: str) -> None:
        self.database = database
        # Identifiers come only from this fixed domain map, never request input.
        self.table, self.entity_table, self.key = {
            "list": ("list_shares", "user_lists", "list_id"),
            "clip": ("clip_shares", "clips", "clip_id"),
        }[resource]

    def state(self, resource_id: int | str) -> str | None:
        with self.database.connect() as connection:
            if (
                connection.execute(
                    f"SELECT 1 FROM {self.entity_table} WHERE id=? AND user_id=?",
                    (resource_id, current_user_id()),
                ).fetchone()
                is None
            ):
                raise LookupError("Resource not found")
            row = connection.execute(
                f"SELECT token FROM {self.table} WHERE {self.key}=?", (resource_id,)
            ).fetchone()
            return row[0] if row else None

    def update(self, resource_id: int | str, token: str | None, timestamp: str) -> str | None:
        with self.database.transaction() as connection:
            if (
                connection.execute(
                    f"SELECT 1 FROM {self.entity_table} WHERE id=? AND user_id=?",
                    (resource_id, current_user_id()),
                ).fetchone()
                is None
            ):
                raise LookupError("Resource not found")
            if token is None:
                connection.execute(f"DELETE FROM {self.table} WHERE {self.key}=?", (resource_id,))
                return None
            connection.execute(
                f"INSERT OR IGNORE INTO {self.table}({self.key},token,created_at) VALUES(?,?,?)",
                (resource_id, token, timestamp),
            )
            return connection.execute(
                f"SELECT token FROM {self.table} WHERE {self.key}=?", (resource_id,)
            ).fetchone()[0]

    def resolve(self, token: str) -> int | str:
        with self.database.connect() as connection:
            row = connection.execute(
                f"SELECT {self.key} FROM {self.table} WHERE token=?", (token,)
            ).fetchone()
            if row is None:
                raise LookupError("Share not found")
            return row[0]
