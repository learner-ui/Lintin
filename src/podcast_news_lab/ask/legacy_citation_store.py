"""SQLite reads for the compatibility Ask citation path."""

from __future__ import annotations

import sqlite3
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.readability import readable_episode_sql
from podcast_news_lab.accounts.visibility import visible_episode_sql
from podcast_news_lab.db import Database


class LegacyCitationStore:
    """Own legacy segment, artifact and sparse-context persistence queries."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def search_segments(
        self,
        query: str,
        limit: int,
        episode_id: int | None = None,
    ) -> list[dict[str, Any]]:
        query = query.strip()
        if not query:
            return []
        # Other users' private episodes never reach Ask citations, and locked
        # transcript text stays out of retrieval (ADR 0001 §7 解锁范围).
        episode_clause = (
            f" AND {visible_episode_sql('s.episode_id', current_user_id())}"
            f" AND {readable_episode_sql('s.episode_id', current_user_id())}"
        )
        if episode_id is not None:
            episode_clause += " AND s.episode_id=?"
        with self.database.connect() as connection:
            try:
                params: list[Any] = ['"' + query.replace('"', '""') + '"']
                if episode_id is not None:
                    params.append(episode_id)
                params.append(limit)
                rows = connection.execute(
                    f"""
                    SELECT s.episode_id, s.start_seconds, s.end_seconds, s.text,
                           e.title AS episode_title, p.title AS podcast_title,
                           p.image_url AS podcast_image_url,
                           bm25(segment_search) AS rank
                    FROM segment_search
                    JOIN segments s ON s.id=segment_search.rowid
                    JOIN episodes e ON e.id=s.episode_id
                    JOIN podcasts p ON p.id=e.podcast_id
                    WHERE segment_search MATCH ? {episode_clause}
                    ORDER BY rank
                    LIMIT ?
                    """,
                    params,
                ).fetchall()
            except sqlite3.OperationalError:
                params = [f"%{query}%"]
                if episode_id is not None:
                    params.append(episode_id)
                params.append(limit)
                rows = connection.execute(
                    f"""
                    SELECT s.episode_id, s.start_seconds, s.end_seconds, s.text,
                           e.title AS episode_title, p.title AS podcast_title,
                           p.image_url AS podcast_image_url,
                           0 AS rank
                    FROM segments s
                    JOIN episodes e ON e.id=s.episode_id
                    JOIN podcasts p ON p.id=e.podcast_id
                    WHERE s.text LIKE ? {episode_clause}
                    ORDER BY e.published_at DESC, s.start_seconds
                    LIMIT ?
                    """,
                    params,
                ).fetchall()
        return [dict(row) for row in rows]

    def segment_window(
        self,
        episode_id: int,
        *,
        window_start: float,
        window_end: float,
    ) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT start_seconds, end_seconds, text
                FROM segments
                WHERE episode_id=? AND end_seconds>=? AND start_seconds<=?
                ORDER BY start_seconds
                """,
                (episode_id, window_start, window_end),
            ).fetchall()
        return [dict(row) for row in rows]

    def corrected_artifacts(self, episode_id: int | None) -> list[dict[str, Any]]:
        params: list[Any] = []
        episode_clause = (
            f" AND {visible_episode_sql('e.id', current_user_id())}"
            f" AND {readable_episode_sql('e.id', current_user_id())}"
        )
        if episode_id is not None:
            episode_clause += " AND e.id=?"
            params.append(episode_id)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT e.id AS episode_id, e.title AS episode_title,
                       p.title AS podcast_title, p.image_url AS podcast_image_url,
                       a.path
                FROM artifacts a
                JOIN episodes e ON e.id=a.episode_id
                JOIN podcasts p ON p.id=e.podcast_id
                WHERE a.kind='transcript_corrected' AND a.status='succeeded'
                      {episode_clause}
                """,
                params,
            ).fetchall()
        return [dict(row) for row in rows]

    def episode_context_rows(self, episode_id: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT chunk.id AS chunk_id, chunk.episode_id,
                       podcast.title AS podcast_title, episode.title AS episode_title,
                       podcast.image_url AS podcast_image_url,
                       chunk.start_seconds, chunk.end_seconds, chunk.speaker,
                       chunk.text, chunk.source_layer
                FROM transcript_chunks chunk
                JOIN episodes episode ON episode.id=chunk.episode_id
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                JOIN search_corpora corpus
                    ON corpus.id=membership.corpus_id AND corpus.slug='library'
                WHERE chunk.episode_id=?
                  AND membership.processing_status='SEARCHABLE'
                  AND (
                      chunk.source_layer='corrected'
                      OR (
                          chunk.source_layer='raw'
                          AND NOT EXISTS(
                              SELECT 1 FROM transcript_chunks preferred
                              WHERE preferred.episode_id=chunk.episode_id
                                AND preferred.source_layer='corrected'
                          )
                      )
                  )
                ORDER BY chunk.start_seconds ASC
                """,
                (episode_id,),
            ).fetchall()
        return [dict(row) for row in rows]
