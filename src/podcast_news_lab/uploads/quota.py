"""Private upload space per user (ADR 0002): free 100 MB unless an administrator sets more."""

from __future__ import annotations

from dataclasses import dataclass

from podcast_news_lab.db import Database

DEFAULT_FREE_QUOTA_BYTES = 100 * 1024 * 1024


@dataclass(frozen=True)
class UploadUsage:
    used_bytes: int
    limit_bytes: int | None

    @property
    def remaining_bytes(self) -> int | None:
        return None if self.limit_bytes is None else max(0, self.limit_bytes - self.used_bytes)


class UploadQuota:
    def __init__(self, database: Database, *, default_bytes: int = DEFAULT_FREE_QUOTA_BYTES):
        self.database = database
        self.default_bytes = default_bytes

    def usage(self, user_id: int) -> UploadUsage:
        with self.database.connect() as connection:
            used = connection.execute(
                """
                SELECT COALESCE(SUM(audio.size_bytes), 0)
                FROM episode_private_access access
                JOIN episode_import_metadata import
                  ON import.episode_id=access.episode_id AND import.source_type='local_upload'
                JOIN artifacts audio
                  ON audio.episode_id=access.episode_id AND audio.kind='audio'
                 AND audio.status='succeeded'
                WHERE access.user_id=?
                """,
                (user_id,),
            ).fetchone()[0]
            row = connection.execute(
                "SELECT upload_quota_bytes FROM users WHERE id=?", (user_id,)
            ).fetchone()
        limit = row[0] if row is not None and row[0] is not None else self.default_bytes
        return UploadUsage(used_bytes=int(used), limit_bytes=int(limit))
