"""Fresh library-scoped candidates for the deterministic related rail."""

from __future__ import annotations

from collections import OrderedDict
from threading import RLock
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id
from podcast_news_lab.accounts.visibility import public_episode_sql, visible_episode_sql
from podcast_news_lab.db import Database
from podcast_news_lab.sqlite_watermark import sqlite_mutation_token

DEFAULT_RELATED_CANDIDATE_LIMIT = 500
SAME_PODCAST_PREFETCH_LIMIT = 50
_CANDIDATE_CACHE_MAX = 32
_candidate_lock = RLock()
_candidate_cache: OrderedDict[tuple[object, ...], tuple[dict[str, Any], ...]] = OrderedDict()


class EpisodeRelatedStore:
    def __init__(self, database: Database, *, limit: int = DEFAULT_RELATED_CANDIDATE_LIMIT) -> None:
        self.database = database
        self.limit = limit

    def candidates(
        self,
        excluded_episode_id: int,
        *,
        target_podcast_id: int | None = None,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        cap = max(1, self.limit if limit is None else limit)
        guest = current_actor().guest
        uid = None if guest else current_user_id()
        db_token = sqlite_mutation_token(self.database)
        cache_key = (
            (db_token, guest, uid, excluded_episode_id, target_podcast_id, cap)
            if db_token is not None
            else None
        )
        if cache_key is not None:
            with _candidate_lock:
                cached = _candidate_cache.get(cache_key)
                if cached is not None:
                    _candidate_cache.move_to_end(cache_key)
                    return [dict(row) for row in cached]

        visible = (
            public_episode_sql("e.id")
            if guest
            else visible_episode_sql("e.id", int(uid or 0))
        )
        corpus_slug = "public" if guest else "library"
        # SQLite CROSS JOIN fixes the loop order: the unique corpus slug, then
        # its (corpus_id, episode_id) primary key in reverse to bound reads to
        # the most recent corpus items without sorting full descriptions.
        with self.database.connect() as connection:
            recent_rows = connection.execute(
                f"""
                SELECT e.id, e.podcast_id, e.title, e.description,
                       e.published_at, e.duration_seconds,
                       p.title AS podcast_title, p.image_url AS podcast_image_url,
                       e.image_url AS episode_image_url
                FROM search_corpora corpus
                CROSS JOIN corpus_episode_memberships membership
                  ON membership.corpus_id=corpus.id
                CROSS JOIN episodes e ON e.id=membership.episode_id
                JOIN podcasts p ON p.id=e.podcast_id
                WHERE corpus.slug=? AND e.id<>?
                  AND {visible}
                ORDER BY membership.episode_id DESC
                LIMIT ?
                """,  # noqa: S608 - the predicate embeds a session integer only
                (corpus_slug, excluded_episode_id, cap),
            ).fetchall()
            same_podcast_rows = (
                connection.execute(
                    f"""
                    SELECT e.id, e.podcast_id, e.title, e.description,
                           e.published_at, e.duration_seconds,
                           p.title AS podcast_title, p.image_url AS podcast_image_url,
                           e.image_url AS episode_image_url
                    FROM episodes e
                    JOIN podcasts p ON p.id=e.podcast_id
                    JOIN corpus_episode_memberships membership ON membership.episode_id=e.id
                    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    WHERE corpus.slug=? AND e.podcast_id=? AND e.id<>?
                      AND {visible}
                    ORDER BY e.published_at DESC, e.id DESC
                    LIMIT ?
                    """,  # noqa: S608 - the predicate embeds a session integer only
                    (
                        corpus_slug,
                        target_podcast_id,
                        excluded_episode_id,
                        min(cap, SAME_PODCAST_PREFETCH_LIMIT),
                    ),
                ).fetchall()
                if target_podcast_id is not None and len(recent_rows) >= cap
                else ()
            )
        if not same_podcast_rows:
            result = [dict(row) for row in reversed(recent_rows)]
        else:
            by_id: dict[int, dict[str, Any]] = {}
            for row in same_podcast_rows:
                by_id[int(row["id"])] = dict(row)
            for row in recent_rows:
                if len(by_id) >= cap:
                    break
                row_id = int(row["id"])
                if row_id not in by_id:
                    by_id[row_id] = dict(row)
            result = [by_id[episode_id] for episode_id in sorted(by_id)]
        if cache_key is not None:
            with _candidate_lock:
                _candidate_cache[cache_key] = tuple(dict(row) for row in result)
                _candidate_cache.move_to_end(cache_key)
                while len(_candidate_cache) > _CANDIDATE_CACHE_MAX:
                    _candidate_cache.popitem(last=False)
        return result
