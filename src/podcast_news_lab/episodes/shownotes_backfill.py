from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.episodes.shownotes_store import (
    EpisodeShownotesBackfillPodcast,
    EpisodeShownotesStore,
)
from podcast_news_lab.episodes.shownotes_sync import (
    EpisodeShownotesSyncReport,
    EpisodeShownotesSyncService,
    XiaoyuzhouFetcher,
)
from podcast_news_lab.feeds.external import fetch_xiaoyuzhou


@dataclass(frozen=True)
class EpisodeShownotesBackfillPodcastReport:
    podcast: EpisodeShownotesBackfillPodcast
    sync: EpisodeShownotesSyncReport

    def as_dict(self) -> dict[str, object]:
        return {
            "podcast_id": self.podcast.podcast_id,
            "podcast_title": self.podcast.title,
            "primary_feed_url": self.podcast.feed_url,
            "missing_count_before": self.podcast.missing_count,
            **self.sync.as_dict(),
        }


@dataclass(frozen=True)
class EpisodeShownotesBackfillReport:
    mode: str
    started_at: str
    completed_at: str
    source_list_limit: int
    integrity_before: str
    integrity_after: str
    backup_path: str | None
    podcasts: tuple[EpisodeShownotesBackfillPodcastReport, ...]

    @property
    def failure_count(self) -> int:
        return sum(len(item.sync.failures) for item in self.podcasts)

    def as_dict(self) -> dict[str, object]:
        sync_reports = [item.sync for item in self.podcasts]
        totals = {
            "podcast_count": len(sync_reports),
            "configured_podcast_count": sum(
                report.source_feed_url is not None for report in sync_reports
            ),
            "not_configured_podcast_count": sum(
                report.status == "not_configured" for report in sync_reports
            ),
            "incomplete_source_window_count": sum(
                not report.source_window_complete for report in sync_reports
            ),
            "candidate_count": sum(report.candidate_count for report in sync_reports),
            "matched_count": sum(report.matched_count for report in sync_reports),
            "would_update_count": sum(
                len(report.would_update_episode_ids) for report in sync_reports
            ),
            "updated_count": sum(len(report.updated_episode_ids) for report in sync_reports),
            "unmatched_count": sum(len(report.unmatched_episode_ids) for report in sync_reports),
            "unchanged_count": sum(len(report.unchanged_episode_ids) for report in sync_reports),
            "rejected_count": sum(len(report.rejected_episode_ids) for report in sync_reports),
            "failure_count": self.failure_count,
        }
        return {
            "mode": self.mode,
            "started_at": self.started_at,
            "completed_at": self.completed_at,
            "source_list_limit": self.source_list_limit,
            "integrity_before": self.integrity_before,
            "integrity_after": self.integrity_after,
            "backup_path": self.backup_path,
            "totals": totals,
            "podcasts": [item.as_dict() for item in self.podcasts],
        }


def sqlite_integrity(path: Path) -> str:
    with sqlite3.connect(path, timeout=30) as connection:
        row = connection.execute("PRAGMA integrity_check").fetchone()
    return str(row[0]) if row else "missing integrity result"


def create_database_backup(
    store: EpisodeShownotesStore,
    backup_dir: Path,
    *,
    now: datetime,
) -> Path:
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = now.astimezone(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    destination = backup_dir / f"podcast-news-lab-before-shownotes-backfill-{stamp}.sqlite3"
    with store.database.connect() as source, sqlite3.connect(destination, timeout=30) as target:
        source.backup(target)
    integrity = sqlite_integrity(destination)
    if integrity != "ok":
        destination.unlink(missing_ok=True)
        raise RuntimeError(f"Shownotes backup integrity check failed: {integrity}")
    return destination


class EpisodeShownotesBackfillService:
    def __init__(
        self,
        store: EpisodeShownotesStore,
        *,
        fetcher: XiaoyuzhouFetcher = fetch_xiaoyuzhou,
        timeout_seconds: float = 30,
        source_list_limit: int = 10_000,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.store = store
        self.fetcher = fetcher
        self.timeout_seconds = timeout_seconds
        self.source_list_limit = source_list_limit
        self.clock = clock or (lambda: datetime.now(UTC))

    def run(
        self,
        *,
        apply: bool,
        backup_dir: Path | None = None,
        podcast_id: int | None = None,
    ) -> EpisodeShownotesBackfillReport:
        started = self.clock()
        integrity_before = sqlite_integrity(self.store.database.path)
        if integrity_before != "ok":
            raise RuntimeError(
                f"Database integrity check failed before backfill: {integrity_before}"
            )

        podcasts = self.store.list_backfill_podcasts(podcast_id=podcast_id)
        backup_path: Path | None = None
        if apply and podcasts:
            if backup_dir is None:
                raise ValueError("backup_dir is required when applying a Shownotes backfill")
            backup_path = create_database_backup(self.store, backup_dir, now=started)

        sync_service = EpisodeShownotesSyncService(
            self.store,
            fetcher=self.fetcher,
            timeout_seconds=self.timeout_seconds,
            max_candidates=None,
            source_list_limit=self.source_list_limit,
        )
        reports = tuple(
            EpisodeShownotesBackfillPodcastReport(
                podcast=podcast,
                sync=sync_service.sync(
                    podcast_id=podcast.podcast_id,
                    episode_ids=None,
                    primary_feed_url=podcast.feed_url,
                    dry_run=not apply,
                ),
            )
            for podcast in podcasts
        )
        integrity_after = sqlite_integrity(self.store.database.path)
        if integrity_after != "ok":
            raise RuntimeError(f"Database integrity check failed after backfill: {integrity_after}")
        return EpisodeShownotesBackfillReport(
            mode="apply" if apply else "dry-run",
            started_at=started.astimezone(UTC).isoformat(),
            completed_at=self.clock().astimezone(UTC).isoformat(),
            source_list_limit=self.source_list_limit,
            integrity_before=integrity_before,
            integrity_after=integrity_after,
            backup_path=str(backup_path) if backup_path else None,
            podcasts=reports,
        )


def write_backfill_report(
    report: EpisodeShownotesBackfillReport,
    report_dir: Path,
) -> Path:
    report_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.fromisoformat(report.started_at).strftime("%Y%m%dT%H%M%S%fZ")
    path = report_dir / f"episode-shownotes-backfill-{report.mode}-{stamp}.json"
    temporary = path.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(report.as_dict(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)
    return path
