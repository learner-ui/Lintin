from __future__ import annotations

import logging
import os
import socket
from dataclasses import dataclass

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.asr.runner import create_backend, transcribe_row
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.manager import DownloadManager
from podcast_news_lab.pipelines.public_feed_sync import (
    PublicFeedSyncPolicy,
    PublicFeedSyncService,
)
from podcast_news_lab.search.public_corpus_store import (
    PublicCatalogSync,
    SQLitePublicCorpusStore,
)


@dataclass(frozen=True)
class PublicCorpusPolicy:
    refresh_interval_seconds: int = 6 * 60 * 60
    max_attempts: int = 3
    priority: int = 100
    lease_seconds: int = 30 * 60
    retry_delay_seconds: int = 60


@dataclass(frozen=True)
class PublicEpisodeOutcome:
    episode_id: int
    job_id: str | None
    status: str
    error: str | None = None


@dataclass(frozen=True)
class PublicCorpusOutcome:
    catalog: PublicCatalogSync
    episodes: tuple[PublicEpisodeOutcome, ...]


def ingest_public_corpus(
    url: str,
    *,
    metadata_limit: int,
    process_limit: int,
    config: AppConfig,
    database: Database,
    logger: logging.Logger,
    backend_name: str = "auto",
    backend: ASRBackend | None = None,
    policy: PublicCorpusPolicy | None = None,
) -> PublicCorpusOutcome:
    """Synchronously advance a small public RSS slice to searchable evidence."""
    if metadata_limit < 1:
        raise ValueError("metadata_limit must be positive")
    if not 0 <= process_limit <= metadata_limit:
        raise ValueError("process_limit must be between zero and metadata_limit")
    policy = policy or PublicCorpusPolicy()
    feed_service = PublicFeedSyncService(
        database,
        config,
        policy=PublicFeedSyncPolicy(
            refresh_interval_seconds=policy.refresh_interval_seconds,
            retry_delay_seconds=policy.retry_delay_seconds,
            lease_seconds=min(policy.lease_seconds, 5 * 60),
        ),
    )
    source = feed_service.register(url)
    metadata = feed_service.sync(
        source.id,
        metadata_limit=metadata_limit,
        force=True,
        processing_policy="eager" if process_limit else "metadata_only",
    )
    if metadata.result == "FAILED":
        raise RuntimeError(metadata.error or "public feed metadata sync failed")
    if metadata.catalog is None:
        raise RuntimeError("public feed metadata sync returned no catalog")
    catalog = metadata.catalog
    store = SQLitePublicCorpusStore(database)
    store.recover_expired_jobs()
    rows = database.episode_rows(catalog.episode_ids)
    manager = DownloadManager(database, config.storage.root, config.download, logger)
    worker = f"{socket.gethostname()}:{os.getpid()}"
    active_backend = backend
    outcomes: list[PublicEpisodeOutcome] = []

    for row in rows[:process_limit]:
        episode_id = int(row["id"])
        if store.episode_status(episode_id) == "SEARCHABLE":
            outcomes.append(PublicEpisodeOutcome(episode_id, None, "SEARCHABLE"))
            continue
        job_id = store.queue_episode(
            episode_id,
            priority=policy.priority,
            max_attempts=policy.max_attempts,
        )
        claimed = store.claim_job(
            job_id,
            lease_owner=worker,
            lease_seconds=policy.lease_seconds,
        )
        if claimed is None:
            outcomes.append(
                PublicEpisodeOutcome(episode_id, job_id, store.episode_status(episode_id))
            )
            continue
        try:
            store.heartbeat_job(
                job_id,
                stage="FETCH_AUDIO",
                lease_seconds=policy.lease_seconds,
            )
            manager.download_one(row)
            store.heartbeat_job(
                job_id,
                stage="TRANSCRIBE",
                lease_seconds=policy.lease_seconds,
            )
            if active_backend is None:
                active_backend = create_backend(config, backend_name)
            transcript_rows = database.pending_transcription_rows(
                episode_ids=[episode_id],
                force=True,
            )
            if len(transcript_rows) != 1:
                raise RuntimeError("downloaded public episode is unavailable for transcription")
            transcribe_row(transcript_rows[0], database, config, active_backend)
            store.heartbeat_job(
                job_id,
                stage="INDEX",
                lease_seconds=policy.lease_seconds,
            )
            store.complete_job(job_id)
            outcomes.append(PublicEpisodeOutcome(episode_id, job_id, "SEARCHABLE"))
        except Exception as exc:  # noqa: BLE001 - persist isolated episode failures
            status = store.fail_job(
                job_id,
                str(exc),
                retry_delay_seconds=policy.retry_delay_seconds,
            )
            logger.error("公共语料处理失败 [%s] %s: %s", episode_id, row["title"], exc)
            outcomes.append(PublicEpisodeOutcome(episode_id, job_id, status, str(exc)))

    return PublicCorpusOutcome(catalog=catalog, episodes=tuple(outcomes))
