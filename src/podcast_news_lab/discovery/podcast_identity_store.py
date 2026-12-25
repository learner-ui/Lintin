"""Read cross-source show identities from the catalog (ADR 0002).

Ranking, search and the Xiaoyuzhou sync share one answer to "is this the same show?"; the
rules live in `podcast_identity`, this store only loads what they compare.
"""

from __future__ import annotations

from collections import OrderedDict, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field
from threading import RLock

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.podcast_identity import (
    PodcastIdentity,
    canonical_aliases,
    is_page_record,
    normalize_text,
    same_show,
)
from podcast_news_lab.sqlite_watermark import sqlite_mutation_token

IDENTITY_EPISODES = 20
_IDENTITY_DB_CACHE_MAX = 8
_identity_lock = RLock()


@dataclass
class _IdentityDbState:
    last_db_token: tuple[object, ...]
    catalog_watermark: tuple[object, ...]
    by_podcast_id: dict[int, PodcastIdentity] = field(default_factory=dict)


_identity_cache: OrderedDict[object, _IdentityDbState] = OrderedDict()


def _catalog_identity_watermark(connection) -> tuple[object, ...]:
    row = connection.execute(
        """
        SELECT
            (SELECT COUNT(*) FROM podcasts),
            (SELECT COALESCE(MAX(id), 0) FROM podcasts),
            (SELECT COALESCE(MAX(resolved_at), '') FROM podcasts),
            (SELECT COUNT(*) FROM episodes),
            (SELECT COALESCE(MAX(id), 0) FROM episodes),
            (SELECT COALESCE(MAX(updated_at), '') FROM episodes)
        """
    ).fetchone()
    return tuple(row) if row is not None else ()


class PodcastIdentityStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def identities(self, podcast_ids: Iterable[int]) -> tuple[PodcastIdentity, ...]:
        ids = tuple(dict.fromkeys(int(podcast_id) for podcast_id in podcast_ids))
        if not ids:
            return ()
        db_token = sqlite_mutation_token(self.database)
        state: _IdentityDbState | None = None
        missing_ids = ids
        if db_token is not None:
            db_key = db_token[0]
            with _identity_lock:
                state = _identity_cache.get(db_key)
                if state is not None and state.last_db_token == db_token:
                    _identity_cache.move_to_end(db_key)
                    missing_ids = tuple(pid for pid in ids if pid not in state.by_podcast_id)
                    if not missing_ids:
                        return tuple(
                            state.by_podcast_id[pid] for pid in ids if pid in state.by_podcast_id
                        )

        with self.database.connect() as connection:
            if db_token is not None:
                db_key = db_token[0]
                watermark = _catalog_identity_watermark(connection)
                with _identity_lock:
                    state = _identity_cache.get(db_key)
                    if state is not None and state.catalog_watermark == watermark:
                        state.last_db_token = db_token
                        _identity_cache.move_to_end(db_key)
                        missing_ids = tuple(pid for pid in ids if pid not in state.by_podcast_id)
                        if not missing_ids:
                            return tuple(
                                state.by_podcast_id[pid]
                                for pid in ids
                                if pid in state.by_podcast_id
                            )
                    else:
                        state = _IdentityDbState(
                            last_db_token=db_token,
                            catalog_watermark=watermark,
                        )
                        _identity_cache[db_key] = state
                        _identity_cache.move_to_end(db_key)
                        while len(_identity_cache) > _IDENTITY_DB_CACHE_MAX:
                            _identity_cache.popitem(last=False)
                        missing_ids = ids

            placeholders = ",".join("?" for _ in missing_ids)
            titles: dict[int, set[str]] = defaultdict(set)
            podcasts = connection.execute(
                f"SELECT id, title, author, apple_collection_id, feed_url FROM podcasts "  # noqa: S608
                f"WHERE id IN ({placeholders})",
                missing_ids,
            ).fetchall()
            # Recent titles are enough: a show mirrored on two platforms publishes the same
            # episodes, while two unrelated shows that share a name almost never do.
            for podcast_id, title in connection.execute(
                f"""
                SELECT podcast_id, title FROM (
                    SELECT podcast_id, title, ROW_NUMBER() OVER (
                        PARTITION BY podcast_id ORDER BY published_at DESC, id DESC
                    ) AS recent
                    FROM episodes WHERE podcast_id IN ({placeholders})
                ) WHERE recent<=?
                """,  # noqa: S608 - placeholders only
                (*missing_ids, IDENTITY_EPISODES),
            ):
                if key := normalize_text(title):
                    titles[int(podcast_id)].add(key)

        loaded = {
            int(row[0]): PodcastIdentity(
                podcast_id=int(row[0]),
                title=str(row[1] or ""),
                author=row[2],
                has_apple_id=bool(row[3]),
                episode_titles=frozenset(titles.get(int(row[0]), ())),
                feed_url=str(row[4] or ""),
            )
            for row in podcasts
        }
        if db_token is not None and state is not None:
            with _identity_lock:
                state.by_podcast_id.update(loaded)
                return tuple(
                    state.by_podcast_id[pid] for pid in ids if pid in state.by_podcast_id
                )
        return tuple(loaded[pid] for pid in ids if pid in loaded)

    def aliases(self, podcast_ids: Iterable[int]) -> dict[int, int]:
        """Duplicate id -> the record that represents the show, among the given ids."""
        return canonical_aliases(self.identities(podcast_ids))

    def existing_feed_record(
        self, title: str, author: str | None, episode_titles: Iterable[str]
    ) -> int | None:
        """The public real-feed record of a show that a platform page would otherwise duplicate."""
        with self.database.connect() as connection:
            ids = [
                int(row[0])
                for row in connection.execute(
                    """
                    SELECT podcast.id FROM podcasts podcast
                    JOIN corpus_podcast_memberships membership
                        ON membership.podcast_id=podcast.id
                    JOIN search_corpora corpus
                        ON corpus.id=membership.corpus_id AND corpus.slug='public'
                    WHERE podcast.title=?
                    """,
                    (title,),
                )
            ]
        candidate = PodcastIdentity(
            podcast_id=0,
            title=title,
            author=author,
            has_apple_id=False,
            episode_titles=frozenset(filter(None, map(normalize_text, episode_titles))),
        )
        matches = [
            identity
            for identity in self.identities(ids)
            if not is_page_record(identity.feed_url) and same_show(identity, candidate)
        ]
        matches.sort(key=lambda identity: (not identity.has_apple_id, identity.podcast_id))
        return matches[0].podcast_id if matches else None

    def episode_by_title(self, podcast_id: int, title: str) -> int | None:
        """A shared, public episode of this show whose title matches (after normalization)."""
        wanted = normalize_text(title)
        if not wanted:
            return None
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT episode.id, episode.title FROM episodes episode
                JOIN corpus_episode_memberships membership ON membership.episode_id=episode.id
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    AND corpus.slug='public'
                WHERE episode.podcast_id=?
                  AND NOT EXISTS (
                      SELECT 1 FROM episode_private_access private_access
                      WHERE private_access.episode_id=episode.id
                  )
                ORDER BY episode.published_at DESC, episode.id DESC
                """,
                (podcast_id,),
            ).fetchall()
        return next((int(row[0]) for row in rows if normalize_text(row[1]) == wanted), None)
