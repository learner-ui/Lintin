from __future__ import annotations

import json
from typing import Annotated, Any

import typer

from podcast_news_lab.episodes.shownotes_backfill import (
    EpisodeShownotesBackfillService,
    write_backfill_report,
)
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore

app = typer.Typer(no_args_is_help=True, help="Auditable Episode Shownotes maintenance")


@app.command("backfill")
def backfill_shownotes(
    context: typer.Context,
    apply: Annotated[
        bool,
        typer.Option("--apply", help="Write verified richer Shownotes after creating a backup"),
    ] = False,
    podcast_id: Annotated[
        int | None,
        typer.Option("--podcast-id", min=1, help="Audit or update only one local podcast"),
    ] = None,
    source_list_limit: Annotated[
        int,
        typer.Option(
            "--source-list-limit",
            min=1,
            max=10_000,
            help="Maximum public source episodes requested per configured podcast",
        ),
    ] = 10_000,
) -> None:
    """Audit historical episodes by default; use --apply for verified writes."""
    runtime: Any = context.obj
    report = EpisodeShownotesBackfillService(
        EpisodeShownotesStore(runtime.database),
        timeout_seconds=runtime.config.download.timeout_seconds,
        source_list_limit=source_list_limit,
    ).run(
        apply=apply,
        backup_dir=runtime.config.storage.root / "backups",
        podcast_id=podcast_id,
    )
    report_path = write_backfill_report(report, runtime.config.storage.root / "reports")
    payload = report.as_dict()
    payload["report_path"] = str(report_path)
    typer.echo(json.dumps(payload, ensure_ascii=False, indent=2))
    if report.failure_count:
        raise typer.Exit(2)
