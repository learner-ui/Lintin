"""Application service for the local podcast catalog and import jobs."""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database
from podcast_news_lab.feeds.external import (
    ExternalSourceError,
    external_source_kind,
    validate_external_url,
    youtube_browser_payload,
)
from podcast_news_lab.jobs.store import ProcessingJobStore
from podcast_news_lab.network import (
    OutboundURLRejected,
    validate_outbound_url,
    validate_outbound_url_syntax,
)


class PodcastImportBadRequest(ValueError):
    """Raised when a podcast import URL is outside the supported boundary."""


class PodcastCatalogNotFound(LookupError):
    """Raised when a catalog refresh targets an unknown podcast."""


class PodcastCatalogService:
    """Own library podcast projections and metadata-only job launch commands."""

    def __init__(
        self,
        database: Database,
        *,
        launch_job: Callable[..., str],
        project_root: Path,
        catalog_refresh: Callable[..., None] | None = None,
    ) -> None:
        self.database = database
        self.launch_job = launch_job
        self.project_root = project_root
        self.catalog_refresh = catalog_refresh

    def list(self, *, query: str = "") -> list[dict[str, Any]]:
        like = f"%{query.strip()}%"
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT p.*, COUNT(e.id) AS episode_count,
                       MAX(e.published_at) AS latest_published_at,
                       COALESCE(state.starred, 0) AS starred,
                       COALESCE(state.notifications_enabled, 0) AS notifications_enabled,
                       COALESCE(state.following, 0) AS following,
                       membership.list_id AS list_id, lists.name AS list_name
                FROM podcasts p
                LEFT JOIN episodes e ON e.podcast_id=p.id
                LEFT JOIN user_podcast_state state
                  ON state.podcast_id=p.id AND state.user_id=?
                LEFT JOIN podcast_list_memberships membership
                  ON membership.podcast_id=p.id AND membership.user_id=?
                LEFT JOIN user_lists lists ON lists.id=membership.list_id
                WHERE (p.title LIKE ? OR COALESCE(p.author, '') LIKE ?)
                  AND (
                      COALESCE(state.following, 0)=1
                      OR COALESCE(state.starred, 0)=1
                      OR COALESCE(state.notifications_enabled, 0)=1
                      OR membership.list_id IS NOT NULL
                  )
                GROUP BY p.id
                ORDER BY latest_published_at DESC
                """,
                (current_user_id(), current_user_id(), like, like),
            ).fetchall()
        return [dict(row) for row in rows]

    def import_podcast(
        self,
        *,
        url: str,
        limit: int,
        podcast_id: int | None,
        visibility: str,
        youtube: dict[str, Any] | None = None,
    ) -> dict[str, str]:
        """``youtube`` carries one video's details read by the user's browser, for a server
        that cannot reach YouTube; the job uses them instead of looking the video up."""
        if not url.startswith(("http://", "https://")):
            raise PodcastImportBadRequest(
                "Use a YouTube, Xiaoyuzhou, Apple Podcasts, or public RSS URL"
            )
        try:
            validate_outbound_url_syntax(url)
        except OutboundURLRejected as exc:
            raise PodcastImportBadRequest(
                "Use a public HTTP or HTTPS URL without private or local addresses"
            ) from exc
        if external_source_kind(url):
            try:
                validate_external_url(url)
            except ExternalSourceError as exc:
                raise PodcastImportBadRequest(str(exc)) from exc
            if youtube is None:
                try:
                    validate_outbound_url(url)
                except (OutboundURLRejected, OSError) as exc:
                    raise PodcastImportBadRequest(
                        "Use a public HTTP or HTTPS URL without private or local addresses"
                    ) from exc
        else:
            try:
                validate_outbound_url(url)
            except (OutboundURLRejected, OSError) as exc:
                raise PodcastImportBadRequest(
                    "Use a public HTTP or HTTPS URL without private or local addresses"
                ) from exc
        browser_youtube: list[str] = []
        if youtube is not None:
            try:
                payload = youtube_browser_payload(url, youtube)
            except ExternalSourceError as exc:
                raise PodcastImportBadRequest(str(exc)) from exc
            fields = {
                "title": payload["title"],
                "author_name": payload["channel"],
                "author_url": payload["channel_url"],
                "thumbnail_url": payload["thumbnail"],
            }
            browser_youtube = ["--youtube-metadata", json.dumps(fields, ensure_ascii=False)]
        import_request_id = uuid.uuid4().hex
        job_id = self.launch_job(
            kind="IMPORT_PODCAST",
            command=[
                str(self.project_root / ".venv" / "bin" / "pnlab"),
                "fetch",
                url,
                "--limit",
                str(limit),
                "--metadata-only",
                "--unfollowed",
                "--record-import",
                "--user-initiated-import",
                "--import-request-id",
                import_request_id,
                *browser_youtube,
                *(["--public-catalog"] if visibility == "public" else []),
            ],
            podcast_id=podcast_id,
        )
        return {"job_id": job_id, "status": "PENDING"}

    def refresh(self) -> dict[str, str]:
        command = [
            str(self.project_root / ".venv" / "bin" / "pnlab"),
            "refresh-library",
            "--limit",
            "100",
            "--follower",
            str(current_user_id()),
        ]
        # Repeated taps join the user's refresh already in flight instead of re-reading feeds.
        active = ProcessingJobStore(self.database).active_command_job("REFRESH_LIBRARY", command)
        if active is not None:
            return {"job_id": active, "status": "RUNNING"}
        job_id = self.launch_job(kind="REFRESH_LIBRARY", command=command)
        return {"job_id": job_id, "status": "PENDING"}

    def refresh_catalog(self, *, podcast_id: int, limit: int = 20) -> dict[str, str]:
        if self.catalog_refresh is None:
            raise RuntimeError("public catalog refresh is not configured")
        with self.database.connect() as connection:
            if (
                connection.execute("SELECT id FROM podcasts WHERE id=?", (podcast_id,)).fetchone()
                is None
            ):
                raise PodcastCatalogNotFound

        job_id = self.launch_job(
            kind="REFRESH_PODCAST_CATALOG",
            command=None,
            podcast_id=podcast_id,
            after_success=lambda: self.catalog_refresh(podcast_id, limit=limit),
        )
        return {"job_id": job_id, "status": "PENDING"}
