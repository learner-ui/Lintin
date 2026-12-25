"""Server maintenance for private uploads (ADR 0002)."""

from __future__ import annotations

import os
from datetime import UTC, datetime
from typing import Annotated

import typer

from podcast_news_lab.uploads.service import UploadAudioService
from podcast_news_lab.uploads.store import UploadStore

uploads_app = typer.Typer(no_args_is_help=True, help="Private upload maintenance")


@uploads_app.command("expire")
def expire(
    context: typer.Context,
    days: Annotated[int | None, typer.Option("--days", min=1)] = None,
) -> None:
    """Delete uploaded audio past the retention period; transcripts and AI results stay."""
    runtime = context.obj
    retention = days or int(os.environ.get("PNLAB_UPLOAD_RETENTION_DAYS", "90"))
    service = UploadAudioService(
        runtime.config.storage.root,
        project_root=runtime.config.storage.root,
        launch_job=lambda **_: "",
        store=UploadStore(runtime.database),
    )
    expired = service.expire(retention_days=retention, now=datetime.now(UTC))
    typer.echo(f"expired {len(expired)} uploads older than {retention} days")
