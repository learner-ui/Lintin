from __future__ import annotations

import json
from typing import Annotated, Any

import typer

from podcast_news_lab.pipelines.public_corpus import (
    PublicCorpusPolicy,
    ingest_public_corpus,
)

app = typer.Typer(no_args_is_help=True, help="Incremental public RSS corpus commands")


@app.command("sync")
def sync_public_corpus(
    context: typer.Context,
    url: str,
    metadata_limit: Annotated[int, typer.Option("--metadata-limit", min=1)] = 20,
    process_limit: Annotated[int, typer.Option("--process-limit", min=0)] = 1,
    backend: Annotated[str, typer.Option("--backend")] = "auto",
    max_attempts: Annotated[int, typer.Option("--max-attempts", min=1, max=10)] = 3,
    retry_delay_seconds: Annotated[
        int, typer.Option("--retry-delay-seconds", min=0, max=86400)
    ] = 60,
) -> None:
    """Sync one public RSS feed and optionally process its newest episodes."""
    runtime: Any = context.obj
    outcome = ingest_public_corpus(
        url,
        metadata_limit=metadata_limit,
        process_limit=process_limit,
        config=runtime.config,
        database=runtime.database,
        logger=runtime.logger,
        backend_name=backend,
        policy=PublicCorpusPolicy(
            max_attempts=max_attempts,
            retry_delay_seconds=retry_delay_seconds,
        ),
    )
    payload = {
        "podcast_id": outcome.catalog.podcast_id,
        "episode_ids": list(outcome.catalog.episode_ids),
        "snapshot_id": outcome.catalog.snapshot_id,
        "run_id": outcome.catalog.run_id,
        "episodes": [episode.__dict__ for episode in outcome.episodes],
    }
    typer.echo(json.dumps(payload, ensure_ascii=False, indent=2))
    if any(episode.status in {"FAILED", "RETRY_WAIT"} for episode in outcome.episodes):
        raise typer.Exit(2)
