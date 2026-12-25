"""SQL for the guest preview surface: public catalog reads and sample publication.

Every episode query embeds the strictly-public visibility predicate — guests hold
no ``episode_private_access`` grants, so a private upload can never appear here
even when its id is guessed. Samples are an explicit publication table, never
derived from "processed" or "admin can see it".
"""

from __future__ import annotations

from typing import Any

from podcast_news_lab.accounts.visibility import public_episode_sql
from podcast_news_lab.db import Database

_PUBLIC_CORPUS = """
    JOIN corpus_episode_memberships membership ON membership.episode_id=episode.id
    JOIN search_corpora corpus ON corpus.id=membership.corpus_id AND corpus.slug='public'
"""

_EPISODE_COLUMNS = """
    episode.id, episode.podcast_id, episode.title, episode.published_at,
    episode.description, episode.duration_seconds, episode.enclosure_url,
    COALESCE(episode.image_url, podcast.image_url) AS image_url,
    podcast.title AS podcast_title, podcast.image_url AS podcast_image_url,
    podcast.author AS podcast_author
"""


class PublicViewStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def completed_translations(self, episode_id: int) -> list[dict[str, Any]]:
        """Read-only shared derivations; no lease expiry, settings or user records."""
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT task,output_json FROM ai_runs WHERE episode_id=? "
                "AND task LIKE 'episode_translation_%' AND status='SUCCEEDED' "
                "AND question IS NULL ORDER BY started_at DESC, id DESC",
                (episode_id,),
            ).fetchall()
        by_task: dict[str, dict[str, Any]] = {}
        for row in rows:
            by_task.setdefault(row["task"], dict(row))
        return list(by_task.values())

    # Episodes ---------------------------------------------------------------------------

    def public_episode(self, episode_id: int) -> dict[str, Any] | None:
        """One public episode's metadata; private and unknown ids are the same None."""

        with self.database.connect() as connection:
            row = connection.execute(
                f"""
                SELECT {_EPISODE_COLUMNS}
                FROM episodes episode JOIN podcasts podcast ON podcast.id=episode.podcast_id
                WHERE episode.id=? AND {public_episode_sql("episode.id")}
                """,  # noqa: S608 - column/visibility fragments are module constants
                (episode_id,),
            ).fetchone()
            if row is None:
                return None
        return dict(row)

    def public_podcast_episodes(
        self,
        podcast_id: int,
        *,
        limit: int,
        offset: int,
        sort: str = "newest",
        include_processing: bool = False,
    ) -> list[dict[str, Any]]:
        """A podcast's public-corpus episodes, metadata only."""
        order = "ASC" if sort == "oldest" else "DESC"
        extra_columns = (
            """,
            EXISTS (
                SELECT 1 FROM ai_runs reading_run
                WHERE reading_run.episode_id=episode.id
                  AND reading_run.task IN ('knowledge', 'knowledge.reduce')
                  AND reading_run.status='SUCCEEDED'
            ) AS _knowledge_ready,
            c.path AS _corrected_path,
            c.status AS _corrected_status,
            cai.path AS _ai_corrected_path,
            cai.status AS _ai_corrected_status
            """
            if include_processing
            else ""
        )
        extra_joins = (
            """
            LEFT JOIN artifacts c
                ON c.episode_id=episode.id AND c.kind='transcript_corrected'
            LEFT JOIN artifacts cai
                ON cai.episode_id=episode.id AND cai.kind='transcript_corrected_ai'
            """
            if include_processing
            else ""
        )

        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT {_EPISODE_COLUMNS}{extra_columns}
                FROM episodes episode
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                {_PUBLIC_CORPUS}
                {extra_joins}
                WHERE episode.podcast_id=? AND {public_episode_sql("episode.id")}
                ORDER BY episode.published_at {order}, episode.id {order}
                LIMIT ? OFFSET ?
                """,  # noqa: S608 - fragments are module constants / bound ints
                (podcast_id, limit, offset),
            ).fetchall()
        return [dict(row) for row in rows]

    def published_sample_rows(self, *, limit: int) -> list[dict[str, Any]]:
        """Published public sample metadata + processing columns in a single query."""
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT {_EPISODE_COLUMNS},
                       EXISTS (
                           SELECT 1 FROM ai_runs reading_run
                           WHERE reading_run.episode_id=episode.id
                             AND reading_run.task IN ('knowledge', 'knowledge.reduce')
                             AND reading_run.status='SUCCEEDED'
                       ) AS _knowledge_ready,
                       c.path AS _corrected_path,
                       c.status AS _corrected_status,
                       cai.path AS _ai_corrected_path,
                       cai.status AS _ai_corrected_status
                FROM public_episode_samples sample
                JOIN episodes episode ON episode.id=sample.episode_id
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                LEFT JOIN artifacts c
                    ON c.episode_id=episode.id AND c.kind='transcript_corrected'
                LEFT JOIN artifacts cai
                    ON cai.episode_id=episode.id AND cai.kind='transcript_corrected_ai'
                WHERE sample.revoked_at IS NULL AND {public_episode_sql("episode.id")}
                ORDER BY sample.published_at DESC, sample.episode_id DESC
                LIMIT ?
                """,  # noqa: S608 - fragments are module constants / bound ints
                (limit,),
            ).fetchall()
        return [dict(row) for row in rows]

    # Podcasts ---------------------------------------------------------------------------

    def public_podcast(self, podcast_id: int) -> dict[str, Any] | None:
        public_count = (
            "SELECT COUNT(*) FROM corpus_episode_memberships membership "
            "JOIN search_corpora corpus ON corpus.id=membership.corpus_id "
            "AND corpus.slug='public' "
            "JOIN episodes listed ON listed.id=membership.episode_id "
            f"WHERE listed.podcast_id=podcast.id AND {public_episode_sql('listed.id')}"
        )
        with self.database.connect() as connection:
            row = connection.execute(
                f"""
                SELECT podcast.id, podcast.title, podcast.author, podcast.description,
                       podcast.image_url, podcast.feed_url,
                       ({public_count}) AS public_episode_count
                FROM podcasts podcast WHERE podcast.id=?
                """,
                (podcast_id,),
            ).fetchone()
            if row is None or int(row["public_episode_count"]) == 0:
                # A podcast is browsable by guests only through its public episodes.
                return None
        return dict(row)

    # Search -----------------------------------------------------------------------------

    def search_episodes(self, query: str, *, limit: int, offset: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT {_EPISODE_COLUMNS}
                FROM episodes episode
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                {_PUBLIC_CORPUS}
                WHERE {public_episode_sql("episode.id")}
                  AND (episode.title LIKE ? ESCAPE '\\' OR podcast.title LIKE ? ESCAPE '\\'
                       OR COALESCE(episode.description, '') LIKE ? ESCAPE '\\')
                ORDER BY episode.published_at DESC, episode.id DESC
                LIMIT ? OFFSET ?
                """,  # noqa: S608 - fragments are module constants / bound ints
                (f"%{query}%", f"%{query}%", f"%{query}%", limit, offset),
            ).fetchall()
        return [dict(row) for row in rows]

    def search_podcasts(self, query: str, *, limit: int, offset: int) -> list[dict[str, Any]]:
        public_count = (
            "SELECT COUNT(*) FROM corpus_episode_memberships membership "
            "JOIN search_corpora corpus ON corpus.id=membership.corpus_id "
            "AND corpus.slug='public' "
            "JOIN episodes listed ON listed.id=membership.episode_id "
            f"WHERE listed.podcast_id=podcast.id AND {public_episode_sql('listed.id')}"
        )
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT podcast.id, podcast.title, podcast.author, podcast.description,
                       podcast.image_url,
                       ({public_count}) AS public_episode_count
                FROM podcasts podcast
                WHERE EXISTS (
                    SELECT 1 FROM corpus_episode_memberships membership
                    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                        AND corpus.slug='public'
                    JOIN episodes listed2 ON listed2.id=membership.episode_id
                    WHERE listed2.podcast_id=podcast.id
                      AND {public_episode_sql("listed2.id")}
                )
                  AND (podcast.title LIKE ? ESCAPE '\\' OR COALESCE(podcast.author, '') LIKE ?
                       ESCAPE '\\' OR COALESCE(podcast.description, '') LIKE ? ESCAPE '\\')
                ORDER BY podcast.title
                LIMIT ? OFFSET ?
                """,
                (f"%{query}%", f"%{query}%", f"%{query}%", limit, offset),
            ).fetchall()
        return [dict(row) for row in rows]

    def recent_public_episodes(self, *, limit: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT episode.id, episode.published_at
                FROM episodes episode
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                {_PUBLIC_CORPUS}
                WHERE {public_episode_sql("episode.id")}
                ORDER BY episode.published_at DESC, episode.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [dict(row) for row in rows]

    def public_podcast_ids(self, *, limit: int) -> list[int]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT membership.podcast_id
                FROM corpus_podcast_memberships membership
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    AND corpus.slug='public'
                JOIN episodes episode ON episode.podcast_id=membership.podcast_id
                WHERE (NOT EXISTS (SELECT 1 FROM episode_private_access private_access
                WHERE private_access.episode_id=episode.id))
                GROUP BY membership.podcast_id
                ORDER BY membership.podcast_id
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [int(row["podcast_id"]) for row in rows]

    # Featured samples -------------------------------------------------------------------

    def publish_sample(
        self, episode_id: int, *, published_by: int, published_at: str, note: str | None
    ) -> bool:
        with self.database.transaction() as connection:
            if not connection.execute(
                f"SELECT {public_episode_sql('?')}",  # noqa: S608 - int-only fragment
                (episode_id,),
            ).fetchone()[0]:
                return False
            connection.execute(
                """
                INSERT INTO public_episode_samples(
                    episode_id, published_by, published_at, note, revoked_at
                ) VALUES (?, ?, ?, ?, NULL)
                ON CONFLICT(episode_id) DO UPDATE SET
                    revoked_at=NULL, published_by=excluded.published_by,
                    published_at=excluded.published_at, note=excluded.note
                """,
                (episode_id, published_by, published_at, note),
            )
        return True

    def revoke_sample(self, episode_id: int, revoked_at: str) -> bool:
        with self.database.transaction() as connection:
            return (
                connection.execute(
                    "UPDATE public_episode_samples SET revoked_at=? "
                    "WHERE episode_id=? AND revoked_at IS NULL",
                    (revoked_at, episode_id),
                ).rowcount
                == 1
            )

    def published_samples(self, *, limit: int) -> list[int]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT episode_id FROM public_episode_samples
                WHERE revoked_at IS NULL
                ORDER BY published_at DESC, episode_id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [int(row["episode_id"]) for row in rows]

    def sample_published(self, episode_id: int) -> bool:
        with self.database.connect() as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM public_episode_samples "
                    "WHERE episode_id=? AND revoked_at IS NULL",
                    (episode_id,),
                ).fetchone()
                is not None
            )
