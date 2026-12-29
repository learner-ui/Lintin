"""System, background-job, and local-upload route composition."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any

from fastapi import FastAPI

from podcast_news_lab.api.system_api import create_system_router
from podcast_news_lab.api.system_service import SystemService
from podcast_news_lab.db import Database
from podcast_news_lab.jobs import JobManager, JobQueryService, create_jobs_router
from podcast_news_lab.uploads import UploadAudioService, create_upload_router
from podcast_news_lab.uploads.quota import UploadQuota
from podcast_news_lab.uploads.store import UploadStore


def install_system(
    app: FastAPI,
    *,
    database: Database,
    data_root: Path,
    project_root: Path,
    jobs: JobManager,
    hosted: bool = False,
    upload_retention_days: int | None = None,
    episode_dependencies: Sequence[Any] = (),
) -> None:
    upload_service = UploadAudioService(
        data_root,
        project_root=project_root,
        launch_job=jobs.launch,
        # Hosted users get a private, size-limited upload space (ADR 0002).
        quota=UploadQuota(database) if hosted else None,
        store=UploadStore(database),
        retention_days=upload_retention_days if hosted else None,
    )
    app.include_router(create_system_router(SystemService(database)))
    app.include_router(
        create_jobs_router(
            JobQueryService(database),
            episode_dependencies=episode_dependencies,
        )
    )
    app.include_router(
        create_upload_router(
            upload_service,
            episode_dependencies=episode_dependencies,
        )
    )
