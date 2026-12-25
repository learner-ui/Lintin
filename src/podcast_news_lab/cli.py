from __future__ import annotations

import json
import shutil
from pathlib import Path
from sqlite3 import Row
from typing import Annotated

import typer

from podcast_news_lab.accounts.actor import actor_from_environment, set_actor
from podcast_news_lab.accounts.cli import accounts_app
from podcast_news_lab.asr.runner import transcribe_pending
from podcast_news_lab.asr.validation import validate_recent_smoke
from podcast_news_lab.config import AppConfig, load_config
from podcast_news_lab.db import Database
from podcast_news_lab.discovery_cli import app as discovery_app
from podcast_news_lab.doctor import checks_as_dict, run_doctor
from podcast_news_lab.download.manager import DownloadManager
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.episodes.shownotes_sync import (
    EpisodeShownotesSyncReport,
    EpisodeShownotesSyncService,
)
from podcast_news_lab.feeds.apple import is_apple_url, resolve_apple_url
from podcast_news_lab.library.catalog_feed_healer import CatalogFeedHealer
from podcast_news_lab.logging import configure_logging
from podcast_news_lab.pipelines.corpus import (
    FetchOutcome,
    fetch_corpus,
    ingest_metadata,
    resolve_source,
)
from podcast_news_lab.pipelines.pilot import run_pilot, select_representative_samples
from podcast_news_lab.public_corpus_cli import app as public_corpus_app
from podcast_news_lab.schemas import FeedResult
from podcast_news_lab.search.benchmark import (
    RetrievalBenchmarkSuite,
    run_retrieval_benchmark,
)
from podcast_news_lab.search.indexing import sync_corrected_transcript_chunks
from podcast_news_lab.shownotes_cli import app as shownotes_app
from podcast_news_lab.uploads.cli import uploads_app

app = typer.Typer(no_args_is_help=True, help="Podcast News Lab Phase 0–3 CLI")
_DEFAULT_INGEST_METADATA = ingest_metadata
app.add_typer(discovery_app, name="discovery")
app.add_typer(public_corpus_app, name="public-corpus")
app.add_typer(shownotes_app, name="shownotes")
app.add_typer(accounts_app, name="accounts")
app.add_typer(uploads_app, name="uploads")


class Runtime:
    def __init__(self, config: AppConfig, verbose: bool) -> None:
        config.prepare_directories()
        self.config = config
        self.database = Database(config.storage.database)
        self.database.migrate()
        self.logger = configure_logging(config.storage.root, verbose)


@app.callback()
def main(
    context: typer.Context,
    config: Annotated[
        Path | None,
        typer.Option("--config", help="TOML configuration file"),
    ] = None,
    verbose: Annotated[bool, typer.Option("--verbose", "-v")] = False,
) -> None:
    # API-launched jobs act for the user who started them (ADR 0001).
    set_actor(actor_from_environment())
    context.obj = Runtime(load_config(config), verbose)


def runtime(context: typer.Context) -> Runtime:
    return context.obj


def _sync_episode_shownotes(
    rt: Runtime,
    feed: FeedResult,
    rows: list[Row],
) -> EpisodeShownotesSyncReport | None:
    if not rows:
        return None
    podcast_ids = {int(row["podcast_id"]) for row in rows}
    if len(podcast_ids) != 1:
        rt.logger.warning("Shownotes sync skipped: metadata rows span multiple podcasts")
        return None
    return EpisodeShownotesSyncService(
        EpisodeShownotesStore(rt.database),
        timeout_seconds=rt.config.download.timeout_seconds,
        logger=rt.logger,
    ).sync(
        podcast_id=podcast_ids.pop(),
        episode_ids=[int(row["id"]) for row in rows],
        primary_feed_url=feed.podcast.feed_url,
    )


@app.command()
def doctor(
    context: typer.Context,
    json_output: Annotated[bool, typer.Option("--json")] = False,
) -> None:
    """Check Phase 0 runtime prerequisites without exposing credential values."""
    rt = runtime(context)
    checks = run_doctor(rt.config)
    if json_output:
        typer.echo(json.dumps(checks_as_dict(checks), ensure_ascii=False, indent=2))
    else:
        for check in checks:
            marker = "PASS" if check.ok else ("WARN" if not check.required else "FAIL")
            typer.echo(f"{marker:4} {check.name:20} {check.detail}")
    if any(not check.ok and check.required for check in checks):
        raise typer.Exit(1)


@app.command("index-search")
def index_search(
    context: typer.Context,
    episode_ids: Annotated[
        list[int] | None,
        typer.Option("--episode-id", min=1, help="limit indexing to one or more episodes"),
    ] = None,
) -> None:
    """Build corrected transcript search chunks without replacing raw evidence."""
    rt = runtime(context)
    results = sync_corrected_transcript_chunks(
        rt.database,
        rt.config.storage.root,
        episode_ids=episode_ids,
    )
    payload = {
        "indexed": sum(item.status == "INDEXED" for item in results),
        "skipped": sum(item.status == "SKIPPED" for item in results),
        "chunk_count": sum(item.chunk_count for item in results),
        "episodes": [item.__dict__ for item in results],
    }
    typer.echo(json.dumps(payload, ensure_ascii=False, indent=2))


@app.command("benchmark-search")
def benchmark_search(
    context: typer.Context,
    suite_path: Annotated[Path, typer.Argument(exists=True, readable=True)],
    output: Annotated[Path | None, typer.Option("--output")] = None,
) -> None:
    """Run an offline retrieval regression suite against the configured database."""
    rt = runtime(context)
    suite = RetrievalBenchmarkSuite.model_validate(
        json.loads(suite_path.read_text(encoding="utf-8"))
    )
    report = run_retrieval_benchmark(rt.database, suite)
    rendered = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(rendered, encoding="utf-8")
    else:
        typer.echo(rendered, nl=False)
    if not report["passed"]:
        raise typer.Exit(1)


@app.command()
def resolve(context: typer.Context, url: str) -> None:
    """Resolve an Apple URL dynamically, or validate a direct RSS URL."""
    rt = runtime(context)
    if is_apple_url(url):
        result = resolve_apple_url(url, min(rt.config.download.timeout_seconds, 60))
        typer.echo(
            json.dumps(
                {
                    "collection_id": result.collection_id,
                    "feed_url": result.feed_url,
                    "title": result.title,
                    "author": result.author,
                    "resolved_at": result.resolved_at.isoformat(),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    feed_url, _ = resolve_source(url, rt.config)
    typer.echo(json.dumps({"feed_url": feed_url, "source": "rss"}, indent=2))


@app.command()
def fetch(
    context: typer.Context,
    url: str,
    limit: Annotated[int, typer.Option("--limit", min=1)] = 3,
    dry_run: Annotated[bool, typer.Option("--dry-run")] = False,
    metadata_only: Annotated[bool, typer.Option("--metadata-only")] = False,
    unfollowed: Annotated[bool, typer.Option("--unfollowed")] = False,
    record_import: Annotated[bool, typer.Option("--record-import")] = False,
    public_catalog: Annotated[bool, typer.Option("--public-catalog")] = False,
    import_request_id: Annotated[str | None, typer.Option("--import-request-id")] = None,
    user_initiated_import: Annotated[bool, typer.Option("--user-initiated-import")] = False,
    youtube_metadata: Annotated[
        str | None,
        typer.Option(
            "--youtube-metadata",
            help="JSON of one video's oEmbed fields, read by a browser that can reach YouTube",
        ),
    ] = None,
) -> None:
    """Resolve and snapshot episodes, optionally downloading their audio."""
    rt = runtime(context)
    browser_youtube = json.loads(youtube_metadata) if youtube_metadata else None
    if browser_youtube is not None and not isinstance(browser_youtube, dict):
        raise typer.BadParameter("--youtube-metadata must be a JSON object")
    shownotes_sync: EpisodeShownotesSyncReport | None = None
    if metadata_only:
        feed, rows, run_id, snapshot_id = ingest_metadata(
            url,
            limit,
            rt.config,
            rt.database,
            follow_new=not unfollowed,
            record_import=record_import,
            public_catalog=public_catalog,
            import_request_id=import_request_id,
            user_initiated_import=user_initiated_import,
            youtube_metadata=browser_youtube,
        )
        shownotes_sync = _sync_episode_shownotes(rt, feed, rows)
        outcome = FetchOutcome(feed, rows, run_id, snapshot_id, [], [])
    else:
        outcome = fetch_corpus(url, limit, rt.config, rt.database, rt.logger, dry_run=dry_run)
    estimate = DownloadManager(
        rt.database, rt.config.storage.root, rt.config.download, rt.logger
    ).estimate(outcome.rows)
    payload = {
        "requested": outcome.feed.requested_count,
        "available": outcome.feed.available_count,
        "selected": len(outcome.rows),
        "snapshot_id": outcome.snapshot_id,
        "run_id": outcome.run_id,
        "estimated_bytes": estimate["estimated_bytes"],
        "downloaded_or_reused": len(outcome.downloads),
        "newly_downloaded": sum(not result.reused for result in outcome.downloads),
        "reused": sum(result.reused for result in outcome.downloads),
        "failed": outcome.failures,
        "dry_run": dry_run,
        "metadata_only": metadata_only,
        "visibility": "public" if public_catalog else "private",
        "episodes": [
            {
                "id": row["id"],
                "guid": row["guid"],
                "title": row["title"],
                "published_at": row["published_at"],
                "duration_seconds": row["duration_seconds"],
            }
            for row in outcome.rows
        ],
    }
    if shownotes_sync is not None:
        payload["shownotes_sync"] = shownotes_sync.as_dict()
    typer.echo(json.dumps(payload, ensure_ascii=False, indent=2))
    if outcome.failures:
        raise typer.Exit(2)


@app.command("refresh-library")
def refresh_library(
    context: typer.Context,
    limit: Annotated[int, typer.Option("--limit", min=1, max=300)] = 100,
    follower: Annotated[
        int | None,
        typer.Option("--follower", min=1, help="Only sources this user follows"),
    ] = None,
) -> None:
    """Refresh followed public sources without downloading or processing audio."""
    rt = runtime(context)
    with rt.database.connect() as connection:
        sources = connection.execute(
            """
            -- Any follower keeps a shared source fresh; each user's inbox is filled on upsert.
            -- A user's own refresh button only re-reads what that user follows.
            SELECT DISTINCT podcast.id, podcast.feed_url
            FROM podcasts podcast
            JOIN user_podcast_state state ON state.podcast_id=podcast.id
            WHERE state.following=1
              AND (? IS NULL OR state.user_id=?)
              AND podcast.feed_url LIKE 'http%'
            ORDER BY podcast.id
            """,
            (follower, follower),
        ).fetchall()
    refreshed: list[int] = []
    failures: list[dict[str, object]] = []
    shownotes_sync: list[dict[str, object]] = []
    healer: CatalogFeedHealer | None = None
    for source in sources:
        podcast_id = int(source["id"])
        try:
            # Re-reading a feed never creates a follow, whoever started the refresh.
            feed, rows, _, _ = ingest_metadata(
                str(source["feed_url"]),
                limit,
                rt.config,
                rt.database,
                follow_new=False,
            )
            report = _sync_episode_shownotes(rt, feed, rows)
            if report is not None and report.status != "not_configured":
                shownotes_sync.append(report.as_dict())
            refreshed.append(podcast_id)
        except Exception as exc:  # noqa: BLE001 - attempt self-healing before recording failure
            if ingest_metadata is _DEFAULT_INGEST_METADATA:
                try:
                    if healer is None:
                        timeout = float(
                            getattr(getattr(rt.config, "download", None), "timeout_seconds", 30.0)
                        )
                        healer = CatalogFeedHealer(rt.database, timeout_seconds=timeout)
                    healed = healer.heal(podcast_id=podcast_id, limit=limit)
                    healed_feed = healer.apply_identity_updates(podcast_id, healed)
                    _, rows = rt.database.upsert_feed(healed_feed, follow_new=False)
                    if healed.live_shownotes_feed_url is not None:
                        report = _sync_episode_shownotes(rt, healed_feed, rows)
                        if report is not None and report.status != "not_configured":
                            shownotes_sync.append(report.as_dict())
                    refreshed.append(podcast_id)
                    rt.logger.info(
                        "资料库来源已通过 %s 自愈刷新 [%s]", healed.strategy, podcast_id
                    )
                    continue
                except Exception:  # noqa: BLE001 - isolate one public source failure
                    pass
            failures.append({"podcast_id": podcast_id, "error": str(exc)})
            rt.logger.warning("资料库来源刷新失败 [%s]: %s", podcast_id, exc)
    typer.echo(
        json.dumps(
            {
                "refreshed": refreshed,
                "failures": failures,
                "shownotes_sync": shownotes_sync,
                "metadata_only": True,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    if sources and not refreshed:
        raise typer.Exit(1)


@app.command("verify-smoke")
def verify_smoke(
    context: typer.Context,
    limit: Annotated[int, typer.Option("--limit", min=1)] = 3,
) -> None:
    """Re-hash and validate recent completed audio/transcript artifacts."""
    rt = runtime(context)
    report = validate_recent_smoke(rt.database, rt.config, limit)
    typer.echo(str(report))


@app.command()
def transcribe(
    context: typer.Context,
    pending: Annotated[bool, typer.Option("--pending")] = True,
    backend: Annotated[str, typer.Option("--backend")] = "auto",
    episode_id: Annotated[int | None, typer.Option("--episode-id", min=1)] = None,
    episode_guid: Annotated[str | None, typer.Option("--episode-guid")] = None,
    episode_index: Annotated[int | None, typer.Option("--episode-index", min=0)] = None,
    force: Annotated[bool, typer.Option("--force")] = False,
) -> None:
    """Transcribe pending audio, optionally restricting to one snapshot item."""
    rt = runtime(context)
    del pending
    episode_ids: list[int] | None = None
    selectors = sum(value is not None for value in (episode_id, episode_guid, episode_index))
    if selectors > 1:
        raise typer.BadParameter("choose only one episode selector")
    if episode_id is not None:
        rows = rt.database.episode_rows([episode_id])
        if not rows:
            raise typer.BadParameter("episode ID not found")
        episode_ids = [episode_id]
    elif episode_guid:
        with rt.database.connect() as connection:
            row = connection.execute(
                "SELECT id FROM episodes WHERE guid=? ORDER BY published_at DESC LIMIT 1",
                (episode_guid,),
            ).fetchone()
        if not row:
            raise typer.BadParameter("episode GUID not found")
        episode_ids = [int(row["id"])]
    elif episode_index is not None:
        rows = rt.database.latest_snapshot_rows()
        if episode_index >= len(rows):
            raise typer.BadParameter("episode index is outside the latest snapshot")
        episode_ids = [int(rows[episode_index]["id"])]
    if episode_ids:
        episode_rows = rt.database.episode_rows(episode_ids)
        missing_audio = []
        for row in episode_rows:
            artifact = rt.database.artifact(int(row["id"]), "audio")
            path = Path(str(artifact["path"])) if artifact and artifact["path"] else None
            if not artifact or artifact["status"] != "succeeded" or not path or not path.is_file():
                missing_audio.append(row)
        if missing_audio:
            _, download_failures = DownloadManager(
                rt.database, rt.config.storage.root, rt.config.download, rt.logger
            ).download_many(missing_audio)
            if download_failures:
                typer.echo(
                    json.dumps(
                        {"succeeded": 0, "failed": download_failures},
                        ensure_ascii=False,
                        indent=2,
                    )
                )
                raise typer.Exit(2)

    succeeded, failures = transcribe_pending(
        rt.database,
        rt.config,
        rt.logger,
        backend_name=backend,
        episode_ids=episode_ids,
        force=force,
    )
    typer.echo(
        json.dumps({"succeeded": succeeded, "failed": failures}, ensure_ascii=False, indent=2)
    )
    if failures:
        raise typer.Exit(2)


@app.command("run-corpus")
def run_corpus(
    context: typer.Context,
    url: str,
    limit: Annotated[int, typer.Option("--limit", min=1)] = 3,
    backend: Annotated[str, typer.Option("--backend")] = "auto",
    dry_run: Annotated[bool, typer.Option("--dry-run")] = False,
    force: Annotated[bool, typer.Option("--force")] = False,
) -> None:
    """Run metadata, download, and ASR as one recoverable corpus pipeline."""
    rt = runtime(context)
    outcome = fetch_corpus(url, limit, rt.config, rt.database, rt.logger, dry_run=dry_run)
    if dry_run:
        typer.echo(
            json.dumps(
                {
                    "requested": limit,
                    "available": outcome.feed.available_count,
                    "selected": len(outcome.rows),
                    "estimated_audio_minutes": round(
                        sum(float(row["duration_seconds"] or 0) for row in outcome.rows) / 60, 2
                    ),
                    "estimated_bytes": DownloadManager(
                        rt.database,
                        rt.config.storage.root,
                        rt.config.download,
                        rt.logger,
                    ).estimate(outcome.rows)["estimated_bytes"],
                    "cloud_api_calls": 0 if backend != "openai" else len(outcome.rows),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    succeeded, failures = transcribe_pending(
        rt.database,
        rt.config,
        rt.logger,
        backend_name=backend,
        episode_ids=[int(row["id"]) for row in outcome.rows],
        force=force,
    )
    typer.echo(
        json.dumps(
            {
                "snapshot_id": outcome.snapshot_id,
                "downloaded_or_reused": len(outcome.downloads),
                "download_failures": outcome.failures,
                "transcribed": succeeded,
                "transcription_failures": failures,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    if outcome.failures or failures:
        raise typer.Exit(2)


@app.command()
def pilot(
    context: typer.Context,
    url: str,
    metadata_limit: Annotated[int, typer.Option("--metadata-limit", min=3)] = 100,
    backend: Annotated[str, typer.Option("--backend")] = "auto",
    dry_run: Annotated[bool, typer.Option("--dry-run")] = False,
) -> None:
    """Select three representative episodes and build a 20–30 minute ASR review pack."""
    rt = runtime(context)
    if dry_run:
        feed, rows, run_id, snapshot_id = ingest_metadata(
            url, metadata_limit, rt.config, rt.database
        )
        choices = select_representative_samples(rows)
        pending_rows = [
            choice.row
            for choice in choices
            if not (
                (artifact := rt.database.artifact(int(choice.row["id"]), "audio"))
                and artifact["status"] == "succeeded"
                and Path(artifact["path"]).exists()
            )
        ]
        estimate = DownloadManager(
            rt.database, rt.config.storage.root, rt.config.download, rt.logger
        ).estimate(pending_rows)
        typer.echo(
            json.dumps(
                {
                    "available": feed.available_count,
                    "metadata_selected": len(rows),
                    "snapshot_id": snapshot_id,
                    "run_id": run_id,
                    "pilot_audio_minutes": 24,
                    "cloud_api_calls": 0 if backend != "openai" else 3,
                    "already_downloaded": len(choices) - len(pending_rows),
                    "estimated_new_download_bytes": estimate["estimated_bytes"],
                    "choices": [
                        {
                            "role": choice.role,
                            "episode_id": choice.row["id"],
                            "guid": choice.row["guid"],
                            "title": choice.row["title"],
                            "published_at": choice.row["published_at"],
                            "duration_seconds": choice.row["duration_seconds"],
                            "reason": choice.reason,
                        }
                        for choice in choices
                    ],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    report = run_pilot(
        url,
        metadata_limit,
        rt.config,
        rt.database,
        rt.logger,
        backend_name=backend,
    )
    typer.echo(str(report))


@app.command()
def status(context: typer.Context) -> None:
    """Show recoverable state counts by artifact stage."""
    rt = runtime(context)
    rows = rt.database.status_counts()
    with rt.database.connect() as connection:
        episode_count = connection.execute("SELECT COUNT(*) FROM episodes").fetchone()[0]
        snapshot = connection.execute(
            "SELECT requested_count, available_count, selected_count, created_at "
            "FROM selection_snapshots ORDER BY id DESC LIMIT 1"
        ).fetchone()
    typer.echo(f"episodes: {episode_count}")
    if snapshot:
        typer.echo(
            "latest snapshot: "
            f"requested={snapshot['requested_count']} available={snapshot['available_count']} "
            f"selected={snapshot['selected_count']} at={snapshot['created_at']}"
        )
    for row in rows:
        typer.echo(f"{row['kind']:24} {row['status']:12} {row['count']}")


@app.command()
def retry(
    context: typer.Context,
    backend: Annotated[str, typer.Option("--backend")] = "auto",
) -> None:
    """Retry only failed downloads and transcripts."""
    rt = runtime(context)
    with rt.database.connect() as connection:
        download_ids = [
            int(row[0])
            for row in connection.execute(
                "SELECT episode_id FROM artifacts WHERE kind='audio' AND status='failed'"
            )
        ]
    rows = rt.database.episode_rows(download_ids)
    downloads, download_failures = DownloadManager(
        rt.database, rt.config.storage.root, rt.config.download, rt.logger
    ).download_many(rows)
    transcribed, transcript_failures = transcribe_pending(
        rt.database, rt.config, rt.logger, backend_name=backend, failed_only=True
    )
    typer.echo(
        json.dumps(
            {
                "downloads_succeeded": len(downloads),
                "download_failures": download_failures,
                "transcripts_succeeded": transcribed,
                "transcript_failures": transcript_failures,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command()
def cleanup(
    context: typer.Context,
    temporary: Annotated[bool, typer.Option("--temporary")] = False,
    apply: Annotated[bool, typer.Option("--apply")] = False,
) -> None:
    """Preview or delete only reconstructible temporary files."""
    rt = runtime(context)
    if not temporary:
        raise typer.BadParameter("only --temporary cleanup is supported")
    candidates = list((rt.config.storage.root / "tmp").glob("**/*"))
    candidates.extend((rt.config.storage.root / "audio").glob("*.part"))
    files = [path for path in candidates if path.is_file()]
    for path in files:
        typer.echo(str(path))
    if apply:
        for path in files:
            path.unlink()
        for directory in sorted(
            [path for path in candidates if path.is_dir()],
            key=lambda item: len(item.parts),
            reverse=True,
        ):
            if directory.exists():
                shutil.rmtree(directory)
        typer.echo(f"removed {len(files)} temporary files")
    else:
        typer.echo(f"preview only: {len(files)} temporary files; add --apply to remove")


@app.command("serve-web")
def serve_web(
    host: Annotated[str, typer.Option("--host")] = "127.0.0.1",
    port: Annotated[int, typer.Option("--port", min=1, max=65535)] = 8787,
) -> None:
    """Serve the local podcast library, transcript, player and processing API."""
    import uvicorn

    uvicorn.run(
        "podcast_news_lab.asgi:app",
        host=host,
        port=port,
        reload=False,
    )


if __name__ == "__main__":
    app()
