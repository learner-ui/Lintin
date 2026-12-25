"""SQL for releasing a user's private upload (ADR 0002)."""

from __future__ import annotations

from podcast_news_lab.db import Database


class UploadStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def release(self, episode_id: int, user_id: int) -> list[str] | None:
        """Drop the user's access. Returns None if it was not their upload, else the file
        paths to remove (empty while another uploader still holds the same recording)."""

        with self.database.transaction() as connection:
            owned = connection.execute(
                """
                SELECT 1 FROM episode_private_access access
                JOIN episode_import_metadata import
                  ON import.episode_id=access.episode_id AND import.source_type='local_upload'
                WHERE access.episode_id=? AND access.user_id=?
                """,
                (episode_id, user_id),
            ).fetchone()
            if owned is None:
                return None
            connection.execute(
                "DELETE FROM episode_private_access WHERE episode_id=? AND user_id=?",
                (episode_id, user_id),
            )
            connection.execute(
                "DELETE FROM user_episode_state WHERE episode_id=? AND user_id=?",
                (episode_id, user_id),
            )
            if connection.execute(
                "SELECT 1 FROM episode_private_access WHERE episode_id=? LIMIT 1", (episode_id,)
            ).fetchone():
                return []
            # Last holder: remove the episode entirely. A private episode must never
            # survive without access rows, because that would make it public.
            paths = [
                row[0]
                for row in connection.execute(
                    "SELECT path FROM artifacts WHERE episode_id=? AND path<>''", (episode_id,)
                )
            ] + [
                row[0]
                for row in connection.execute(
                    "SELECT output_path FROM ai_runs "
                    "WHERE episode_id=? AND output_path IS NOT NULL",
                    (episode_id,),
                )
            ]
            connection.execute("DELETE FROM episodes WHERE id=?", (episode_id,))
            return paths

    def expired_audio(self, cutoff: str) -> list[tuple[int, str]]:
        """Uploaded audio imported before ``cutoff`` that still exists."""
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT audio.episode_id, audio.path
                FROM artifacts audio
                JOIN episode_import_metadata import
                  ON import.episode_id=audio.episode_id AND import.source_type='local_upload'
                WHERE audio.kind='audio' AND audio.status='succeeded' AND import.created_at<?
                """,
                (cutoff,),
            ).fetchall()
        return [(int(row[0]), str(row[1])) for row in rows]

    def mark_audio_expired(self, episode_id: int) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE artifacts SET status='purged' WHERE episode_id=? AND kind='audio'",
                (episode_id,),
            )
