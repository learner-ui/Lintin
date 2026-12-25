from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.schemas import FeedResult

PUBLIC_EPISODE_JOB = "PUBLIC_CORPUS_EPISODE"


@dataclass(frozen=True)
class PublicCatalogSync:
    podcast_id: int
    episode_ids: tuple[int, ...]
    run_id: str
    snapshot_id: int


class SQLitePublicCorpusStore:
    """Persist public-feed catalog, membership, and recoverable job state."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def latest_catalog(self, podcast_id: int, *, episode_limit: int) -> PublicCatalogSync | None:
        with self.database.connect() as connection:
            snapshot = connection.execute(
                """
                SELECT id, run_id
                FROM selection_snapshots
                WHERE podcast_id=?
                ORDER BY id DESC
                LIMIT 1
                """,
                (podcast_id,),
            ).fetchone()
            if snapshot is None:
                return None
            episode_rows = connection.execute(
                """
                SELECT episode_id
                FROM selection_snapshot_items
                WHERE snapshot_id=?
                ORDER BY position
                LIMIT ?
                """,
                (int(snapshot["id"]), episode_limit),
            ).fetchall()
        return PublicCatalogSync(
            podcast_id=podcast_id,
            episode_ids=tuple(int(row["episode_id"]) for row in episode_rows),
            run_id=str(snapshot["run_id"]),
            snapshot_id=int(snapshot["id"]),
        )

    def set_episode_processing_policy(
        self, episode_ids: tuple[int, ...], *, processing_policy: str
    ) -> None:
        if not episode_ids:
            return
        if processing_policy not in {"metadata_only", "on_demand", "eager"}:
            raise ValueError(f"invalid processing policy: {processing_policy}")
        placeholders = ",".join("?" for _ in episode_ids)
        with self.database.transaction() as connection:
            connection.execute(
                f"""
                UPDATE corpus_episode_memberships
                SET processing_policy=?
                WHERE corpus_id=(SELECT id FROM search_corpora WHERE slug='public')
                  AND episode_id IN ({placeholders})
                """,  # noqa: S608 - placeholders are generated from integer IDs
                (processing_policy, *episode_ids),
            )

    def sync_catalog(
        self,
        feed: FeedResult,
        *,
        discovery_source: str = "rss",
        processing_policy: str = "eager",
        append_only: bool = False,
        connection: sqlite3.Connection | None = None,
    ) -> PublicCatalogSync:
        """Publish a complete public catalog in one SQLite transaction.

        Search-directory opens first fetch and validate the external podcast/RSS
        metadata, then call this method.  Keeping the podcast, episode,
        membership, snapshot, and searchable-status writes in one transaction
        prevents a provider failure or constraint error from exposing a
        half-created public catalog.  This intentionally never creates a
        library membership, user state, import provenance, or processing job.
        """
        if processing_policy not in {"metadata_only", "on_demand", "eager"}:
            raise ValueError(f"invalid processing policy: {processing_policy}")
        timestamp = datetime.now(UTC)
        timestamp_text = timestamp.isoformat()
        with (
            self.database.transaction()
            if connection is None
            else nullcontext(connection) as connection
        ):
            connection.execute(
                """
                INSERT INTO podcasts(
                    apple_collection_id, title, author, description, image_url,
                    feed_url, resolved_at, raw_lookup_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(feed_url) DO UPDATE SET
                    apple_collection_id=excluded.apple_collection_id,
                    title=excluded.title,
                    author=excluded.author,
                    description=excluded.description,
                    image_url=excluded.image_url,
                    resolved_at=excluded.resolved_at,
                    raw_lookup_json=excluded.raw_lookup_json
                WHERE ?
                """,
                (
                    feed.podcast.apple_collection_id,
                    feed.podcast.title,
                    feed.podcast.author,
                    feed.podcast.description,
                    feed.podcast.image_url,
                    feed.podcast.feed_url,
                    feed.podcast.resolved_at.isoformat(),
                    feed.podcast.raw_lookup_json,
                    not append_only,
                ),
            )
            podcast_row = connection.execute(
                "SELECT id FROM podcasts WHERE feed_url=?",
                (feed.podcast.feed_url,),
            ).fetchone()
            if podcast_row is None:
                raise RuntimeError("public catalog podcast write returned no identity")
            podcast_id = int(podcast_row["id"])

            corpus = connection.execute(
                "SELECT id FROM search_corpora WHERE slug='public' AND enabled=1"
            ).fetchone()
            if corpus is None:
                raise ValueError("public search corpus is unavailable")
            corpus_id = int(corpus["id"])
            episode_ids: list[int] = []
            for episode in feed.episodes:
                if (
                    append_only
                    and connection.execute(
                        "SELECT 1 FROM episodes WHERE podcast_id=? AND episode_key=?",
                        (podcast_id, episode.episode_key),
                    ).fetchone()
                ):
                    continue
                connection.execute(
                    """
                    INSERT INTO episodes(
                        podcast_id, guid, episode_key, title, published_at, description,
                        duration_seconds, enclosure_url, enclosure_type,
                        enclosure_declared_length, episode_url, explicit, rss_item_hash,
                        image_url, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(podcast_id, episode_key) DO UPDATE SET
                        guid=excluded.guid,
                        title=excluded.title,
                        published_at=excluded.published_at,
                        description=excluded.description,
                        duration_seconds=excluded.duration_seconds,
                        enclosure_url=excluded.enclosure_url,
                        enclosure_type=excluded.enclosure_type,
                        enclosure_declared_length=excluded.enclosure_declared_length,
                        episode_url=excluded.episode_url,
                        explicit=excluded.explicit,
                        rss_item_hash=excluded.rss_item_hash,
                        image_url=COALESCE(excluded.image_url, episodes.image_url),
                        updated_at=excluded.updated_at
                    """,
                    (
                        podcast_id,
                        episode.guid,
                        episode.episode_key,
                        episode.title,
                        episode.published_at.isoformat(),
                        episode.description,
                        episode.duration_seconds,
                        episode.enclosure_url,
                        episode.enclosure_type,
                        episode.enclosure_declared_length,
                        episode.episode_url,
                        episode.explicit,
                        episode.rss_item_hash,
                        episode.image_url,
                        timestamp_text,
                        timestamp_text,
                    ),
                )
                episode_row = connection.execute(
                    "SELECT id FROM episodes WHERE podcast_id=? AND episode_key=?",
                    (podcast_id, episode.episode_key),
                ).fetchone()
                if episode_row is None:
                    raise RuntimeError("public catalog episode write returned no identity")
                episode_id = int(episode_row["id"])
                episode_ids.append(episode_id)
                connection.execute(
                    """
                    INSERT INTO corpus_episode_memberships(
                        corpus_id, episode_id, discovery_source, processing_policy,
                        processing_status, added_at, last_seen_at
                    ) VALUES (?, ?, ?, ?, 'CATALOGED', ?, ?)
                    ON CONFLICT(corpus_id, episode_id) DO UPDATE SET
                        discovery_source=excluded.discovery_source,
                        processing_policy=excluded.processing_policy,
                        last_seen_at=excluded.last_seen_at
                    """,
                    (
                        corpus_id,
                        episode_id,
                        discovery_source,
                        processing_policy,
                        timestamp_text,
                        timestamp_text,
                    ),
                )

            run_id = uuid.uuid4().hex
            cursor = connection.execute(
                """
                INSERT INTO selection_snapshots(
                    run_id, podcast_id, requested_count, available_count,
                    selected_count, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    run_id,
                    podcast_id,
                    feed.requested_count,
                    feed.available_count,
                    len(episode_ids),
                    timestamp_text,
                ),
            )
            snapshot_id = int(cursor.lastrowid)
            connection.executemany(
                """
                INSERT INTO selection_snapshot_items(snapshot_id, episode_id, position)
                VALUES (?, ?, ?)
                """,
                [
                    (snapshot_id, episode_id, position)
                    for position, episode_id in enumerate(episode_ids)
                ],
            )
            connection.execute(
                """
                INSERT INTO corpus_podcast_memberships(
                    corpus_id, podcast_id, discovery_source, added_at, last_seen_at
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(corpus_id, podcast_id) DO UPDATE SET
                    discovery_source=excluded.discovery_source,
                    last_seen_at=excluded.last_seen_at
                """,
                (
                    corpus_id,
                    podcast_id,
                    discovery_source,
                    timestamp_text,
                    timestamp_text,
                ),
            )
            if episode_ids:
                placeholders = ",".join("?" for _ in episode_ids)
                connection.execute(
                    f"""
                    UPDATE corpus_episode_memberships
                    SET processing_status='SEARCHABLE',
                        searchable_at=COALESCE(searchable_at, ?),
                        error_message=NULL, last_seen_at=?
                    WHERE corpus_id=?
                      AND episode_id IN ({placeholders})
                      AND episode_id IN (
                          SELECT DISTINCT episode_id FROM transcript_chunks
                      )
                    """,  # noqa: S608 - placeholders are generated from integer IDs
                    (timestamp_text, timestamp_text, corpus_id, *episode_ids),
                )
            return PublicCatalogSync(
                podcast_id=podcast_id,
                episode_ids=tuple(episode_ids),
                run_id=run_id,
                snapshot_id=snapshot_id,
            )

    def queue_episode(
        self,
        episode_id: int,
        *,
        priority: int,
        max_attempts: int,
    ) -> str:
        timestamp = now_iso()
        with self.database.transaction() as connection:
            episode = connection.execute(
                """
                SELECT episode.rss_item_hash
                FROM episodes episode
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                WHERE episode.id=? AND corpus.slug='public'
                """,
                (episode_id,),
            ).fetchone()
            if episode is None:
                raise ValueError(f"episode is not in the public corpus: {episode_id}")
            existing = connection.execute(
                """
                SELECT id, status FROM processing_jobs
                WHERE episode_id=? AND kind=?
                  AND status IN ('PENDING', 'RUNNING', 'RETRY_WAIT')
                ORDER BY created_at DESC LIMIT 1
                """,
                (episode_id, PUBLIC_EPISODE_JOB),
            ).fetchone()
            if existing is not None:
                return str(existing["id"])

            job_id = uuid.uuid4().hex
            connection.execute(
                """
                INSERT INTO processing_jobs(
                    id, user_id, episode_id, kind, status, command_json, created_at,
                    stage, max_attempts, priority, available_at,
                    input_fingerprint, updated_at
                ) VALUES (?, ?, ?, ?, 'PENDING', ?, ?, 'FETCH_AUDIO', ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    current_user_id(),
                    episode_id,
                    PUBLIC_EPISODE_JOB,
                    json.dumps({"schema_version": "public-corpus-job-v1"}),
                    timestamp,
                    max_attempts,
                    priority,
                    timestamp,
                    str(episode["rss_item_hash"]),
                    timestamp,
                ),
            )
            connection.execute(
                """
                UPDATE corpus_episode_memberships
                SET processing_status='QUEUED', error_message=NULL, last_seen_at=?
                WHERE episode_id=?
                  AND corpus_id=(SELECT id FROM search_corpora WHERE slug='public')
                  AND processing_status!='SEARCHABLE'
                """,
                (timestamp, episode_id),
            )
        return job_id

    def claim_job(
        self,
        job_id: str,
        *,
        lease_owner: str,
        lease_seconds: int,
    ) -> dict[str, object] | None:
        timestamp = datetime.now(UTC)
        with self.database.transaction() as connection:
            job = connection.execute(
                "SELECT * FROM processing_jobs WHERE id=? AND kind=?",
                (job_id, PUBLIC_EPISODE_JOB),
            ).fetchone()
            if job is None or str(job["status"]) not in {"PENDING", "RETRY_WAIT"}:
                return None
            available_at = job["available_at"]
            if available_at and datetime.fromisoformat(str(available_at)) > timestamp:
                return None
            connection.execute(
                """
                UPDATE processing_jobs
                SET status='RUNNING', attempt=attempt+1,
                    started_at=COALESCE(started_at, ?), lease_owner=?,
                    lease_expires_at=?, heartbeat_at=?, available_at=NULL,
                    finished_at=NULL, error_message=NULL, updated_at=?
                WHERE id=?
                """,
                (
                    timestamp.isoformat(),
                    lease_owner,
                    (timestamp + timedelta(seconds=lease_seconds)).isoformat(),
                    timestamp.isoformat(),
                    timestamp.isoformat(),
                    job_id,
                ),
            )
            connection.execute(
                """
                UPDATE corpus_episode_memberships
                SET processing_status='PROCESSING', error_message=NULL, last_seen_at=?
                WHERE episode_id=?
                  AND corpus_id=(SELECT id FROM search_corpora WHERE slug='public')
                """,
                (timestamp.isoformat(), int(job["episode_id"])),
            )
            claimed = connection.execute(
                "SELECT * FROM processing_jobs WHERE id=?", (job_id,)
            ).fetchone()
        return dict(claimed) if claimed is not None else None

    def recover_expired_jobs(self) -> tuple[str, ...]:
        timestamp = datetime.now(UTC)
        recovered: list[str] = []
        with self.database.transaction() as connection:
            jobs = connection.execute(
                """
                SELECT * FROM processing_jobs
                WHERE kind=? AND status='RUNNING'
                  AND lease_expires_at IS NOT NULL AND lease_expires_at<=?
                ORDER BY created_at
                """,
                (PUBLIC_EPISODE_JOB, timestamp.isoformat()),
            ).fetchall()
            for job in jobs:
                job_id = str(job["id"])
                episode_id = int(job["episode_id"])
                searchable = connection.execute(
                    """
                    SELECT 1 FROM corpus_episode_memberships membership
                    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    WHERE corpus.slug='public' AND membership.episode_id=?
                      AND membership.processing_status='SEARCHABLE'
                      AND EXISTS(
                          SELECT 1 FROM transcript_chunks chunk
                          WHERE chunk.episode_id=membership.episode_id
                      )
                    """,
                    (episode_id,),
                ).fetchone()
                if searchable is not None:
                    connection.execute(
                        """
                        UPDATE processing_jobs
                        SET status='SUCCEEDED', stage='INDEX', finished_at=?,
                            lease_owner=NULL, lease_expires_at=NULL,
                            heartbeat_at=?, error_message=NULL, updated_at=?
                        WHERE id=?
                        """,
                        (
                            timestamp.isoformat(),
                            timestamp.isoformat(),
                            timestamp.isoformat(),
                            job_id,
                        ),
                    )
                else:
                    retrying = int(job["attempt"]) < int(job["max_attempts"])
                    status = "RETRY_WAIT" if retrying else "FAILED"
                    connection.execute(
                        """
                        UPDATE processing_jobs
                        SET status=?, available_at=?, finished_at=?,
                            lease_owner=NULL, lease_expires_at=NULL,
                            heartbeat_at=?, error_message='worker lease expired', updated_at=?
                        WHERE id=?
                        """,
                        (
                            status,
                            timestamp.isoformat() if retrying else None,
                            timestamp.isoformat(),
                            timestamp.isoformat(),
                            timestamp.isoformat(),
                            job_id,
                        ),
                    )
                    connection.execute(
                        """
                        UPDATE corpus_episode_memberships
                        SET processing_status='FAILED',
                            error_message='worker lease expired', last_seen_at=?
                        WHERE episode_id=?
                          AND corpus_id=(
                              SELECT id FROM search_corpora WHERE slug='public'
                          )
                        """,
                        (timestamp.isoformat(), episode_id),
                    )
                recovered.append(job_id)
        return tuple(recovered)

    def heartbeat_job(
        self,
        job_id: str,
        *,
        stage: str,
        lease_seconds: int,
    ) -> None:
        timestamp = datetime.now(UTC)
        with self.database.transaction() as connection:
            updated = connection.execute(
                """
                UPDATE processing_jobs
                SET stage=?, heartbeat_at=?, lease_expires_at=?, updated_at=?
                WHERE id=? AND kind=? AND status='RUNNING'
                """,
                (
                    stage,
                    timestamp.isoformat(),
                    (timestamp + timedelta(seconds=lease_seconds)).isoformat(),
                    timestamp.isoformat(),
                    job_id,
                    PUBLIC_EPISODE_JOB,
                ),
            )
            if updated.rowcount != 1:
                raise RuntimeError(f"public corpus job is not running: {job_id}")

    def complete_job(self, job_id: str) -> None:
        timestamp = now_iso()
        with self.database.transaction() as connection:
            job = connection.execute(
                "SELECT episode_id FROM processing_jobs WHERE id=? AND status='RUNNING'",
                (job_id,),
            ).fetchone()
            if job is None:
                raise RuntimeError(f"public corpus job is not running: {job_id}")
            searchable = connection.execute(
                """
                SELECT 1
                FROM corpus_episode_memberships membership
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                WHERE corpus.slug='public' AND membership.episode_id=?
                  AND membership.processing_status='SEARCHABLE'
                  AND EXISTS(
                      SELECT 1 FROM transcript_chunks chunk
                      WHERE chunk.episode_id=membership.episode_id
                  )
                """,
                (int(job["episode_id"]),),
            ).fetchone()
            if searchable is None:
                raise RuntimeError("public episode has no searchable transcript index")
            connection.execute(
                """
                UPDATE processing_jobs
                SET status='SUCCEEDED', stage='INDEX', finished_at=?,
                    lease_owner=NULL, lease_expires_at=NULL, heartbeat_at=?,
                    error_message=NULL, updated_at=?
                WHERE id=?
                """,
                (timestamp, timestamp, timestamp, job_id),
            )

    def fail_job(
        self,
        job_id: str,
        error: str,
        *,
        retry_delay_seconds: int,
    ) -> str:
        timestamp = datetime.now(UTC)
        with self.database.transaction() as connection:
            job = connection.execute(
                "SELECT episode_id, attempt, max_attempts FROM processing_jobs WHERE id=?",
                (job_id,),
            ).fetchone()
            if job is None:
                raise ValueError(f"public corpus job not found: {job_id}")
            retrying = int(job["attempt"]) < int(job["max_attempts"])
            status = "RETRY_WAIT" if retrying else "FAILED"
            available_at = (
                (timestamp + timedelta(seconds=retry_delay_seconds)).isoformat()
                if retrying
                else None
            )
            connection.execute(
                """
                UPDATE processing_jobs
                SET status=?, available_at=?, finished_at=?, error_message=?,
                    lease_owner=NULL, lease_expires_at=NULL, heartbeat_at=?, updated_at=?
                WHERE id=?
                """,
                (
                    status,
                    available_at,
                    timestamp.isoformat(),
                    error[:1000],
                    timestamp.isoformat(),
                    timestamp.isoformat(),
                    job_id,
                ),
            )
            connection.execute(
                """
                UPDATE corpus_episode_memberships
                SET processing_status='FAILED', error_message=?, last_seen_at=?
                WHERE episode_id=?
                  AND corpus_id=(SELECT id FROM search_corpora WHERE slug='public')
                """,
                (error[:1000], timestamp.isoformat(), int(job["episode_id"])),
            )
        return status

    def episode_status(self, episode_id: int) -> str:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT membership.processing_status
                FROM corpus_episode_memberships membership
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                WHERE corpus.slug='public' AND membership.episode_id=?
                """,
                (episode_id,),
            ).fetchone()
        if row is None:
            raise ValueError(f"episode is not in the public corpus: {episode_id}")
        return str(row["processing_status"])
