from __future__ import annotations

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from podcast_news_lab.db import Database, now_iso


@dataclass(frozen=True)
class EpisodeShownotesCandidate:
    episode_id: int
    title: str
    published_at: datetime
    duration_seconds: float | None
    description: str
    episode_url: str | None


@dataclass(frozen=True)
class EpisodeShownotesSourceSeed:
    episode_id: int
    title: str
    published_at: datetime
    duration_seconds: float | None
    source_url: str


@dataclass(frozen=True)
class EpisodeShownotesBackfillPodcast:
    podcast_id: int
    title: str
    feed_url: str
    missing_count: int


def _published_at(value: object) -> datetime:
    return datetime.fromisoformat(str(value).replace("Z", "+00:00"))


@dataclass(frozen=True)
class XiaoyuzhouPageEpisode:
    episode_id: int
    episode_key: str
    episode_url: str


class EpisodeShownotesStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def list_xiaoyuzhou_episodes_without_source(self, *, limit: int) -> list[XiaoyuzhouPageEpisode]:
        """Public episodes read from a Xiaoyuzhou show page (flattened text) whose own episode
        page, which carries the full Shownotes, has not been stored yet; newest first."""
        if limit <= 0:
            return []
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT episode.id, episode.episode_key, episode.episode_url
                FROM episodes episode
                JOIN corpus_episode_memberships membership ON membership.episode_id=episode.id
                JOIN search_corpora corpus
                    ON corpus.id=membership.corpus_id AND corpus.slug='public'
                LEFT JOIN episode_shownotes_sources source ON source.episode_id=episode.id
                WHERE episode.episode_key LIKE 'xiaoyuzhou:%'
                  AND episode.episode_url LIKE 'https://www.xiaoyuzhoufm.com/episode/%'
                  AND source.episode_id IS NULL
                ORDER BY episode.published_at DESC, episode.id DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [XiaoyuzhouPageEpisode(int(row[0]), str(row[1]), str(row[2])) for row in rows]

    def list_missing_candidates(
        self,
        *,
        podcast_id: int,
        episode_ids: Sequence[int] | None,
        limit: int | None,
    ) -> list[EpisodeShownotesCandidate]:
        normalized_ids = (
            tuple(dict.fromkeys(int(value) for value in episode_ids if value > 0))
            if episode_ids is not None
            else None
        )
        if normalized_ids == () or (limit is not None and limit <= 0):
            return []
        filters = ["episode.podcast_id=?", "source.episode_id IS NULL"]
        parameters: list[object] = [podcast_id]
        if normalized_ids is not None:
            placeholders = ",".join("?" for _ in normalized_ids)
            filters.append(f"episode.id IN ({placeholders})")
            parameters.extend(normalized_ids)
        limit_clause = ""
        if limit is not None:
            limit_clause = "LIMIT ?"
            parameters.append(limit)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT episode.id, episode.title, episode.published_at,
                       episode.duration_seconds, episode.description, episode.episode_url
                FROM episodes episode
                LEFT JOIN episode_shownotes_sources source
                  ON source.episode_id=episode.id
                WHERE {" AND ".join(filters)}
                ORDER BY episode.published_at DESC, episode.id DESC
                {limit_clause}
                """,  # noqa: S608 - placeholders are generated only from integer IDs
                parameters,
            ).fetchall()
        return [
            EpisodeShownotesCandidate(
                episode_id=int(row["id"]),
                title=str(row["title"]),
                published_at=_published_at(row["published_at"]),
                duration_seconds=(
                    float(row["duration_seconds"]) if row["duration_seconds"] is not None else None
                ),
                description=str(row["description"] or ""),
                episode_url=str(row["episode_url"]) if row["episode_url"] else None,
            )
            for row in rows
        ]

    def list_backfill_podcasts(
        self,
        *,
        podcast_id: int | None = None,
    ) -> list[EpisodeShownotesBackfillPodcast]:
        filters = ["podcast.feed_url LIKE 'http%'"]
        parameters: list[object] = []
        if podcast_id is not None:
            filters.append("podcast.id=?")
            parameters.append(podcast_id)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT podcast.id, podcast.title, podcast.feed_url,
                       COUNT(episode.id) AS missing_count
                FROM podcasts podcast
                JOIN episodes episode ON episode.podcast_id=podcast.id
                LEFT JOIN episode_shownotes_sources source
                  ON source.episode_id=episode.id
                WHERE {" AND ".join(filters)}
                  AND source.episode_id IS NULL
                GROUP BY podcast.id, podcast.title, podcast.feed_url
                ORDER BY podcast.id
                """,  # noqa: S608 - optional predicate is static and values stay parameterized
                parameters,
            ).fetchall()
        return [
            EpisodeShownotesBackfillPodcast(
                podcast_id=int(row["id"]),
                title=str(row["title"]),
                feed_url=str(row["feed_url"]),
                missing_count=int(row["missing_count"]),
            )
            for row in rows
        ]

    def latest_source_seed(
        self,
        *,
        podcast_id: int,
        source_type: str,
    ) -> EpisodeShownotesSourceSeed | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT episode.id, episode.title, episode.published_at,
                       episode.duration_seconds, source.source_url
                FROM episode_shownotes_sources source
                JOIN episodes episode ON episode.id=source.episode_id
                WHERE episode.podcast_id=? AND source.source_type=?
                ORDER BY source.fetched_at DESC, episode.published_at DESC
                LIMIT 1
                """,
                (podcast_id, source_type),
            ).fetchone()
        if row is None:
            return None
        return EpisodeShownotesSourceSeed(
            episode_id=int(row["id"]),
            title=str(row["title"]),
            published_at=_published_at(row["published_at"]),
            duration_seconds=(
                float(row["duration_seconds"]) if row["duration_seconds"] is not None else None
            ),
            source_url=str(row["source_url"]),
        )

    def upsert_source(
        self,
        episode_id: int,
        *,
        source_type: str,
        source_url: str,
        shownotes_html: str,
        fetched_at: str | None = None,
    ) -> None:
        source_type = source_type.strip()
        source_url = source_url.strip()
        shownotes_html = shownotes_html.strip()
        if not source_type or not source_url or not shownotes_html:
            raise ValueError("Shownotes source fields must not be empty")
        shownotes_sha256 = hashlib.sha256(shownotes_html.encode("utf-8")).hexdigest()
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO episode_shownotes_sources(
                    episode_id, source_type, source_url, shownotes_html,
                    shownotes_sha256, fetched_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(episode_id) DO UPDATE SET
                    source_type=excluded.source_type,
                    source_url=excluded.source_url,
                    shownotes_html=excluded.shownotes_html,
                    shownotes_sha256=excluded.shownotes_sha256,
                    fetched_at=excluded.fetched_at
                """,
                (
                    episode_id,
                    source_type,
                    source_url,
                    shownotes_html,
                    shownotes_sha256,
                    fetched_at or now_iso(),
                ),
            )
