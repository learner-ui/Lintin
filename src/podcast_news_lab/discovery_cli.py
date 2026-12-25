from __future__ import annotations

import json
from pathlib import Path
from typing import Annotated, Any

import typer

from podcast_news_lab.discovery.podcast_index import PodcastIndexClient
from podcast_news_lab.discovery.podcast_index_credentials import (
    delete_podcast_index_credentials,
    load_podcast_index_credentials,
    save_podcast_index_credentials,
)
from podcast_news_lab.discovery.reference_collections import (
    ReferenceCollectionImporter,
    load_prefetched_feeds,
    load_prefetched_pins,
    load_reference_collections,
    prefetch_reference_feeds,
)
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.discovery.sync import (
    DEFAULT_APPLE_STOREFRONTS,
    sync_apple_regions,
    sync_podcast_index_discovery,
)
from podcast_news_lab.discovery.topic_collections import (
    curate_topic_collections,
    load_retired_collection_ids,
    load_topic_briefs,
)
from podcast_news_lab.discovery.xyzrank import sync_xyzrank, sync_xyzrank_popularity
from podcast_news_lab.discovery.youtube import sync_youtube_discovery
from podcast_news_lab.discovery.youtube_transfer import (
    collect_youtube_payloads,
    import_youtube_transfer,
    read_transfer,
)

app = typer.Typer(no_args_is_help=True, help="Public podcast discovery catalog commands")
PROJECT_ROOT = Path(__file__).resolve().parents[2]


@app.command("podcast-index-credentials")
def podcast_index_credentials(
    context: typer.Context,
    clear: Annotated[
        bool,
        typer.Option("--clear", help="Delete saved Podcast Index credentials"),
    ] = False,
    status: Annotated[
        bool,
        typer.Option("--status", help="Only report whether both credentials are available"),
    ] = False,
) -> None:
    """Save Podcast Index credentials without exposing them in command history."""
    runtime: Any = context.obj
    data_root = runtime.config.storage.root
    if clear:
        delete_podcast_index_credentials(data_root=data_root)
        typer.echo(json.dumps({"configured": False, "cleared": True}))
        return
    if status:
        configured = load_podcast_index_credentials(data_root=data_root) is not None
        typer.echo(json.dumps({"configured": configured}))
        return
    api_key = typer.prompt("Podcast Index API key", hide_input=True).strip()
    api_secret = typer.prompt("Podcast Index API secret", hide_input=True).strip()
    save_podcast_index_credentials(
        data_root=data_root,
        api_key=api_key,
        api_secret=api_secret,
    )
    typer.echo(json.dumps({"configured": True}))


@app.command("sync-podcast-index")
def sync_podcast_index(
    context: typer.Context,
    scope: Annotated[
        str,
        typer.Option("--scope", help="Stable source scope stored with this snapshot"),
    ] = "zh",
    languages: Annotated[
        str,
        typer.Option("--languages", help="Comma-separated Podcast Index language filters"),
    ] = "zh,zh-cn,zh-tw",
    category: Annotated[
        str | None,
        typer.Option("--category", help="Optional Podcast Index category filter"),
    ] = None,
    limit: Annotated[int, typer.Option("--limit", min=1, max=1000)] = 25,
    episodes_per_podcast: Annotated[
        int,
        typer.Option("--episodes-per-podcast", min=1, max=50),
    ] = 8,
) -> None:
    """Sync Podcast Index trending feeds and RSS metadata without audio downloads."""
    runtime: Any = context.obj
    credentials = load_podcast_index_credentials(data_root=runtime.config.storage.root)
    if credentials is None:
        raise typer.BadParameter(
            "Podcast Index credentials are absent; run "
            "`pnlab discovery podcast-index-credentials` first"
        )
    selected_languages = tuple(value.strip() for value in languages.split(",") if value.strip())
    outcome = sync_podcast_index_discovery(
        config=runtime.config,
        database=runtime.database,
        logger=runtime.logger,
        scope=scope,
        languages=selected_languages,
        category=category,
        limit=limit,
        episodes_per_podcast=episodes_per_podcast,
        podcast_index_client=PodcastIndexClient(
            api_key=credentials.api_key,
            api_secret=credentials.api_secret,
        ),
    )
    typer.echo(
        json.dumps(
            {
                "snapshot_id": outcome.snapshot_id,
                "scope": outcome.storefront,
                "source_url": outcome.source_url,
                "podcast_ids": list(outcome.podcast_ids),
                "episode_count": outcome.episode_count,
                "item_failures": [failure.__dict__ for failure in outcome.failures],
            },
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command("set-collection")
def set_collection(
    context: typer.Context,
    collection_id: Annotated[str, typer.Option("--id")],
    name: Annotated[str, typer.Option("--name")],
    episode_ids: Annotated[
        str,
        typer.Option("--episode-ids", help="Comma-separated public episode IDs in order"),
    ],
    description: Annotated[str | None, typer.Option("--description")] = None,
    curator: Annotated[str | None, typer.Option("--curator")] = None,
    sort_order: Annotated[int, typer.Option("--sort-order")] = 0,
) -> None:
    """Create or replace one explicitly curated public episode collection."""
    runtime: Any = context.obj
    try:
        selected_ids = tuple(int(value.strip()) for value in episode_ids.split(","))
    except ValueError as exc:
        raise typer.BadParameter("--episode-ids must contain integers") from exc
    SQLiteDiscoveryStore(runtime.database).replace_editorial_collection(
        collection_id=collection_id,
        name=name,
        episode_ids=selected_ids,
        description=description,
        curator_name=curator,
        sort_order=sort_order,
    )
    typer.echo(
        json.dumps(
            {
                "id": collection_id.strip().lower(),
                "episode_count": len(dict.fromkeys(selected_ids)),
                "published": True,
            },
            ensure_ascii=False,
        )
    )


@app.command("curate-topics")
def curate_topics(
    context: typer.Context,
    briefs: Annotated[
        Path,
        typer.Option("--briefs", help="Auditable editorial topic brief JSON"),
    ] = PROJECT_ROOT / "config" / "editorial-topics.json",
    dry_run: Annotated[
        bool,
        typer.Option("--dry-run", help="Rank candidates without changing collections"),
    ] = False,
) -> None:
    """Build fresh topic-led collections from public metadata without media processing."""
    runtime: Any = context.obj
    outcomes = curate_topic_collections(
        runtime.database,
        load_topic_briefs(briefs),
        dry_run=dry_run,
        retire_collection_ids=load_retired_collection_ids(briefs),
    )
    typer.echo(
        json.dumps(
            {
                "briefs": str(briefs),
                "dry_run": dry_run,
                "selection_basis": "metadata_topic_editorial_v1",
                "collections": [
                    {
                        "id": item.id,
                        "name": item.name,
                        "status": item.status,
                        "episode_ids": list(item.episode_ids),
                        "podcast_count": item.podcast_count,
                        "source_types": list(item.source_types),
                    }
                    for item in outcomes
                ],
            },
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command("sync-youtube")
def sync_youtube(
    context: typer.Context,
    briefs: Annotated[
        Path,
        typer.Option("--briefs", help="Topic briefs whose names become auditable searches"),
    ] = PROJECT_ROOT / "config" / "editorial-topics.json",
    scope: Annotated[str, typer.Option("--scope")] = "global",
    results_per_query: Annotated[
        int,
        typer.Option("--results-per-query", min=1, max=20),
    ] = 6,
    limit: Annotated[int, typer.Option("--limit", min=1, max=100)] = 48,
) -> None:
    """Create a metadata-only YouTube episode snapshot without downloading media."""
    runtime: Any = context.obj
    topic_briefs = load_topic_briefs(briefs)
    outcome = sync_youtube_discovery(
        runtime.database,
        queries=tuple(f"{brief.name} podcast" for brief in topic_briefs),
        scope=scope,
        results_per_query=results_per_query,
        limit=limit,
    )
    typer.echo(
        json.dumps(
            {
                "snapshot_id": outcome.snapshot_id,
                "scope": scope,
                "queries": list(outcome.queries),
                "episode_ids": list(outcome.episode_ids),
                "failures": [item.__dict__ for item in outcome.failures],
                "metadata_only": True,
                "media_downloaded": False,
            },
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command("collect-youtube")
def collect_youtube(
    out: Annotated[Path, typer.Option("--out", help="Transfer file to write")],
    briefs: Annotated[
        Path,
        typer.Option("--briefs", help="Topic briefs whose names become auditable searches"),
    ] = PROJECT_ROOT / "config" / "editorial-topics.json",
    scope: Annotated[str, typer.Option("--scope")] = "global",
    results_per_query: Annotated[int, typer.Option("--results-per-query", min=1, max=20)] = 6,
    limit: Annotated[int, typer.Option("--limit", min=1, max=100)] = 48,
) -> None:
    """Collect YouTube search metadata for a server that cannot reach YouTube (no DB write)."""
    data = collect_youtube_payloads(
        tuple(f"{brief.name} podcast" for brief in load_topic_briefs(briefs)),
        scope=scope,
        results_per_query=results_per_query,
        limit=limit,
    )
    out.parent.mkdir(parents=True, exist_ok=True)
    temporary = out.with_name(out.name + ".partial")
    temporary.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    temporary.replace(out)
    failed = [query for query, item in data["payloads"].items() if "error" in item]
    typer.echo(json.dumps({"queries": len(data["payloads"]), "failed": failed}, ensure_ascii=False))


@app.command("import-youtube")
def import_youtube(
    context: typer.Context,
    transfer: Path,
    consume: Annotated[
        bool, typer.Option("--consume", help="Delete the file after import")
    ] = False,
) -> None:
    """Record a collected YouTube transfer as this server's discovery snapshot."""
    runtime: Any = context.obj
    outcome = import_youtube_transfer(runtime.database, read_transfer(transfer))
    if consume:
        transfer.unlink(missing_ok=True)
    typer.echo(
        json.dumps(
            {
                "snapshot_id": outcome.snapshot_id,
                "episode_ids": len(outcome.episode_ids),
                "failures": len(outcome.failures),
                "metadata_only": True,
            }
        )
    )


@app.command("sync-xyzrank")
def sync_xyzrank_command(
    context: typer.Context,
    podcasts: Annotated[int, typer.Option("--podcasts", min=1, max=100)] = 50,
    episodes: Annotated[int, typer.Option("--episodes", min=1, max=100)] = 30,
    shownotes: Annotated[
        int,
        typer.Option("--shownotes", min=0, max=1000, help="Episode pages read for Shownotes"),
    ] = 150,
) -> None:
    """Sync the public xyzrank Xiaoyuzhou rankings (metadata only, no media)."""
    runtime: Any = context.obj
    outcome = sync_xyzrank(
        runtime.database,
        podcast_limit=podcasts,
        episode_limit=episodes,
        shownotes_budget=shownotes,
    )
    typer.echo(json.dumps(outcome))


@app.command("sync-popularity")
def sync_popularity_command(context: typer.Context) -> None:
    """Read the public xyzrank podcast list (play counts) used to order search results."""
    runtime: Any = context.obj
    typer.echo(json.dumps(sync_xyzrank_popularity(runtime.database)))


@app.command("import-collections")
def import_collections_command(
    context: typer.Context,
    source: Annotated[Path, typer.Argument(help="Captured reference collection list (JSON)")],
    apply: Annotated[
        bool, typer.Option("--apply", help="Write collections and hide all others")
    ] = False,
    feeds: Annotated[
        Path | None,
        typer.Option("--feeds", help="Feeds from prefetch-collections; no network is used"),
    ] = None,
) -> None:
    """Mirror a captured reference collection list (metadata only; dry run by default)."""
    runtime: Any = context.obj
    collections = load_reference_collections(source)
    importer = ReferenceCollectionImporter(
        runtime.database,
        prefetched=load_prefetched_feeds(feeds) if feeds else None,
        pins=load_prefetched_pins(feeds) if feeds else None,
    )
    report = importer.run(collections, apply=apply)
    typer.echo(json.dumps(report, ensure_ascii=False, indent=2))


@app.command("prefetch-collections")
def prefetch_collections_command(
    source: Annotated[Path, typer.Argument(help="Captured reference collection list (JSON)")],
    output: Annotated[Path, typer.Option("--output", help="Where to write the feeds file")],
    existing: Annotated[
        Path | None,
        typer.Option("--existing", help="An earlier feeds file; only its gaps are filled"),
    ] = None,
) -> None:
    """Read each show's public feed here and keep only the wanted episodes (no database)."""
    result = prefetch_reference_feeds(
        load_reference_collections(source),
        existing=load_prefetched_feeds(existing) if existing else None,
        pins=load_prefetched_pins(existing) if existing else None,
    )
    output.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    typer.echo(
        json.dumps(
            {"feeds": len(result["feeds"]), "errors": result["errors"]},
            ensure_ascii=False,
            indent=2,
        )
    )


@app.command("sync-apple")
def sync_apple(
    context: typer.Context,
    storefront: Annotated[
        str | None,
        typer.Option("--storefront", min=2, max=2, help="Sync one storefront only"),
    ] = None,
    storefronts: Annotated[
        str,
        typer.Option(
            "--storefronts",
            help="Comma-separated storefronts used when --storefront is omitted",
        ),
    ] = ",".join(DEFAULT_APPLE_STOREFRONTS),
    limit: Annotated[int, typer.Option("--limit", min=1, max=100)] = 10,
    episodes_per_podcast: Annotated[int, typer.Option("--episodes-per-podcast", min=1, max=50)] = 8,
) -> None:
    """Sync regional Apple charts and RSS metadata without downloading audio."""
    # Apple documents an approximate 20 calls/minute limit for Search/Lookup.
    # sync_apple_regions spaces uncached lookups by 3.1 seconds by default.
    # Source: https://developer.apple.com/library/archive/documentation/AudioVideo/
    # Conceptual/iTuneSearchAPI/Searching.html
    runtime: Any = context.obj
    selected = (storefront,) if storefront else tuple(storefronts.split(","))
    outcome = sync_apple_regions(
        config=runtime.config,
        database=runtime.database,
        logger=runtime.logger,
        storefronts=selected,
        limit=limit,
        episodes_per_podcast=episodes_per_podcast,
    )
    typer.echo(
        json.dumps(
            {
                "storefronts": [item.storefront for item in outcome.outcomes],
                "snapshots": [
                    {
                        "snapshot_id": item.snapshot_id,
                        "storefront": item.storefront,
                        "source_url": item.source_url,
                        "podcast_ids": list(item.podcast_ids),
                        "episode_count": item.episode_count,
                        "item_failures": [failure.__dict__ for failure in item.failures],
                    }
                    for item in outcome.outcomes
                ],
                "storefront_failures": [failure.__dict__ for failure in outcome.failures],
            },
            ensure_ascii=False,
            indent=2,
        )
    )
