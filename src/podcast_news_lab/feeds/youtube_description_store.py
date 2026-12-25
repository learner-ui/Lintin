"""Durable YouTube description freshness, retry leases and reversible updates."""

import hashlib

from podcast_news_lab.db import Database, now_iso


class YouTubeDescriptionStore:
    def __init__(self, database: Database):
        self.database = database

    def candidates(self, now: float, limit: int):
        with self.database.connect() as connection:
            return connection.execute(
                """SELECT e.id, e.episode_key, e.episode_url, e.description, e.updated_at,
                          COALESCE(r.failures, 0) AS failures
                   FROM episodes e LEFT JOIN youtube_description_refresh r ON r.episode_id=e.id
                   WHERE e.enclosure_type='video/youtube' AND e.episode_key LIKE 'youtube:%'
                     AND COALESCE(r.next_attempt, 0)<=?
                   ORDER BY COALESCE(r.next_attempt, 0),
                            CASE WHEN COALESCE(e.description,'')='' THEN 0 ELSE 1 END, e.id
                   LIMIT ?""",
                (now, limit),
            ).fetchall()

    def claim(self, episode_id: int, now: float) -> bool:
        with self.database.transaction() as connection:
            result = connection.execute(
                """INSERT INTO youtube_description_refresh(episode_id,status,next_attempt)
                   VALUES (?, 'running', ?)
                   ON CONFLICT(episode_id) DO UPDATE SET
                   status='running',next_attempt=excluded.next_attempt
                   WHERE youtube_description_refresh.next_attempt<=?""",
                (episode_id, now + 900, now),
            )
            return result.rowcount == 1

    def imported(self, episode_ids: list[int], now: float):
        """A complete import already fetched watch metadata; don't fetch it again."""
        with self.database.transaction() as connection:
            for episode_id in episode_ids:
                row = connection.execute(
                    "SELECT description FROM episodes WHERE id=?", (episode_id,)
                ).fetchone()
                if row:
                    description = row["description"] or ""
                    self._success(connection, episode_id, description, now)

    @staticmethod
    def _success(connection, episode_id, description, now, status="succeeded"):
        connection.execute(
            """INSERT INTO youtube_description_refresh
               (episode_id,status,checked_at,next_attempt,failures,error_type,description_sha256)
               VALUES (?,?,?,?,0,NULL,?) ON CONFLICT(episode_id) DO UPDATE SET
               status=excluded.status, checked_at=excluded.checked_at,
               next_attempt=excluded.next_attempt, failures=0,error_type=NULL,
               description_sha256=excluded.description_sha256""",
            (
                episode_id,
                status,
                now,
                now + (604800 if description else 86400),
                hashlib.sha256(description.encode()).hexdigest(),
            ),
        )

    def publish(self, original, description: str, now: float, lease: float) -> str:
        with self.database.transaction() as connection:
            row = connection.execute(
                """SELECT e.description,e.updated_at,r.status,r.next_attempt FROM episodes e
                   JOIN youtube_description_refresh r ON r.episode_id=e.id WHERE e.id=?""",
                (original["id"],),
            ).fetchone()
            if not row or row["status"] != "running" or row["next_attempt"] != lease:
                return "superseded"
            if (
                row["description"] != original["description"]
                or row["updated_at"] != original["updated_at"]
            ):
                # A concurrent import owns the newer record. Retry later, never overwrite it.
                connection.execute(
                    "UPDATE youtube_description_refresh SET status='superseded',next_attempt=? "
                    "WHERE episode_id=?",
                    (now + 900, original["id"]),
                )
                return "superseded"
            old = row["description"] or ""
            if not description and old:
                self._success(connection, original["id"], old, now, "empty_source")
                connection.execute(
                    "UPDATE youtube_description_refresh SET next_attempt=? WHERE episode_id=?",
                    (now + 86400, original["id"]),
                )
                return "empty_source"
            changed = old != description
            if changed:
                connection.execute(
                    "INSERT INTO youtube_description_revisions"
                    "(episode_id,changed_at,old_description,new_sha256) VALUES(?,?,?,?)",
                    (original["id"], now, old, hashlib.sha256(description.encode()).hexdigest()),
                )
                connection.execute(
                    "UPDATE episodes SET description=?,updated_at=? WHERE id=?",
                    (description, now_iso(), original["id"]),
                )
            self._success(connection, original["id"], description, now)
            return "updated" if changed else "unchanged"

    def failed(self, episode_id: int, error: Exception, now: float, lease: float):
        with self.database.transaction() as connection:
            connection.execute(
                """UPDATE youtube_description_refresh SET status='failed',
                   failures=MIN(failures+1,10),
                   next_attempt=? + MIN(900 * (1 << MIN(failures, 5)),21600), error_type=?
                   WHERE episode_id=? AND status='running' AND next_attempt=?""",
                (now, type(error).__name__, episode_id, lease),
            )
