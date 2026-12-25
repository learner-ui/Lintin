"""Reversible quarantine of historical channel tabs misclassified as videos.

No automatic startup repair: a maintainer must explicitly call quarantine.
Only untouched channel-tab records qualify; real user work blocks the move.
"""

import json
import re
import sqlite3

from podcast_news_lab.db import Database, now_iso

_DEPENDENCIES = ("episode_import_metadata", "user_episode_state", "corpus_episode_memberships")
_CHANNEL_ID = re.compile(r"UC[a-zA-Z0-9_-]{22}\Z")


def _quoted(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


class YouTubeCatalogRepair:
    def __init__(self, database: Database):
        self.database = database

    @staticmethod
    def _payload(connection: sqlite3.Connection, episode_id: int) -> dict:
        row = connection.execute("SELECT * FROM episodes WHERE id=?", (episode_id,)).fetchone()
        if row is None:
            raise ValueError("Episode not found")
        episode = dict(row)
        identity = str(episode["episode_key"]).removeprefix("youtube:")
        if (
            not str(episode["episode_key"]).startswith("youtube:")
            or not _CHANNEL_ID.fullmatch(identity)
            or episode["enclosure_type"] != "video/youtube"
            or not str(episode["title"]).endswith((" - Shorts", " - Videos", " - Live"))
        ):
            raise ValueError("Not a proven YouTube channel-tab artifact")
        payload = {"episodes": [episode]}
        for table in _DEPENDENCIES:
            payload[table] = [
                dict(r)
                for r in connection.execute(
                    f"SELECT * FROM {_quoted(table)} WHERE episode_id=?", (episode_id,)
                )
            ]
        for state in payload["user_episode_state"]:
            if any(
                state.get(key)
                for key in (
                    "starred",
                    "completed",
                    "queued",
                    "play_position_seconds",
                    "list_name",
                    "last_played_at",
                    "is_read",
                )
            ):
                raise ValueError("Episode has user activity; manual review required")
        # Block any other episode association (notes, clips, media, jobs, AI,
        # indexes, lists...), including future schema additions and non-FK IDs.
        tables = [
            r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        ]
        for table in tables:
            if table in {*_DEPENDENCIES, "episodes", "youtube_catalog_quarantine"}:
                continue
            columns = {r[1] for r in connection.execute(f"PRAGMA table_info({_quoted(table)})")}
            references = {"episode_id"} if "episode_id" in columns else set()
            references.update(
                r[3]
                for r in connection.execute(f"PRAGMA foreign_key_list({_quoted(table)})")
                if r[2] == "episodes"
            )
            for column in references:
                if connection.execute(
                    f"SELECT 1 FROM {_quoted(table)} WHERE {_quoted(column)}=? LIMIT 1",
                    (episode_id,),
                ).fetchone():
                    raise ValueError(f"Episode has protected association: {table}")
        return payload

    def audit(self) -> list[dict]:
        results = []
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT id,title FROM episodes WHERE episode_key LIKE 'youtube:UC%'"
            ).fetchall()
            for row in rows:
                try:
                    self._payload(connection, row["id"])
                    error = None
                except ValueError as exc:
                    error = str(exc)
                results.append({"episode_id": row["id"], "title": row["title"], "blocker": error})
        return results

    def quarantine(self, episode_ids: list[int]) -> None:
        with self.database.transaction() as connection:
            # Reserve the write transaction before validating, preventing edits
            # between the protection check and the archive move.
            connection.execute("BEGIN IMMEDIATE")
            payloads = {eid: self._payload(connection, eid) for eid in dict.fromkeys(episode_ids)}
            for episode_id, payload in payloads.items():
                connection.execute(
                    "INSERT INTO youtube_catalog_quarantine "
                    "(episode_id,reason,payload_json,archived_at) VALUES (?,?,?,?)",
                    (episode_id, "channel_tab_is_not_video", json.dumps(payload), now_iso()),
                )
                for table in _DEPENDENCIES:
                    connection.execute(
                        f"DELETE FROM {_quoted(table)} WHERE episode_id=?", (episode_id,)
                    )
                connection.execute("DELETE FROM episodes WHERE id=?", (episode_id,))

    def restore(self, episode_id: int) -> None:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT payload_json FROM youtube_catalog_quarantine "
                "WHERE episode_id=? AND restored_at IS NULL",
                (episode_id,),
            ).fetchone()
            if row is None:
                raise ValueError("No active archive")
            payload = json.loads(row[0])
            for table in ("episodes", *_DEPENDENCIES):
                for record in payload[table]:
                    columns = ",".join(_quoted(key) for key in record)
                    placeholders = ",".join("?" for _ in record)
                    connection.execute(
                        f"INSERT INTO {_quoted(table)} ({columns}) VALUES ({placeholders})",
                        tuple(record.values()),
                    )
            connection.execute(
                "UPDATE youtube_catalog_quarantine SET restored_at=? WHERE episode_id=?",
                (now_iso(), episode_id),
            )
