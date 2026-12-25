"""Explicit launchd/CLI metadata-only worker; never starts from a page request."""

import argparse
import json
import logging
from dataclasses import asdict
from pathlib import Path

from podcast_news_lab.config import AppConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.refresh_service import DiscoveryRefreshService
from podcast_news_lab.discovery.refresh_store import DiscoveryRefreshStore
from podcast_news_lab.discovery.sync import sync_apple_regions
from podcast_news_lab.discovery.topic_collections import curate_topic_collections, load_topic_briefs
from podcast_news_lab.discovery.xyzrank import sync_xyzrank, sync_xyzrank_popularity
from podcast_news_lab.discovery.youtube import sync_youtube_discovery
from podcast_news_lab.feeds.youtube_description_refresh import YouTubeDescriptionRefresh
from podcast_news_lab.feeds.youtube_description_store import YouTubeDescriptionStore


def select_sources(sources, *, editorial_only: bool, no_youtube: bool, no_editorial=False):
    """Narrow configured sources for this host (mainland servers skip YouTube; a host whose
    collections are curated by hand skips automatic topic curation)."""
    return [
        source
        for source in sources
        if (not editorial_only or source["provider"] == "editorial")
        and not (no_youtube and source["provider"] == "youtube")
        and not (no_editorial and source["provider"] == "editorial")
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--status", action="store_true")
    parser.add_argument(
        "--editorial-topics",
        type=Path,
        default=Path(__file__).resolve().parents[3] / "config/editorial-topics.json",
    )
    parser.add_argument("--editorial-only", action="store_true")
    parser.add_argument("--descriptions-only", action="store_true")
    # Mainland servers cannot reach YouTube; their snapshots arrive via import-youtube.
    parser.add_argument("--no-youtube", action="store_true")
    # Collections maintained by hand (e.g. the reference mirror) must not be replaced by topics.
    parser.add_argument("--no-editorial", action="store_true")
    args = parser.parse_args()
    config = AppConfig(
        storage=StorageConfig(root=args.data_root.resolve(), database=args.database.resolve())
    )
    database = Database(config.storage.database)
    database.migrate()
    store = DiscoveryRefreshStore(database, config.storage.root, args.editorial_topics)
    if args.status:
        print(json.dumps({"sources": store.sources(), "state": store.load()}))
        return
    if args.editorial_only or args.no_youtube or args.no_editorial:
        all_sources = store.sources
        store.sources = lambda: select_sources(
            all_sources(),
            editorial_only=args.editorial_only,
            no_youtube=args.no_youtube,
            no_editorial=args.no_editorial,
        )

    def refresh(source):
        if source["provider"] == "apple":
            sync_apple_regions(
                config=config,
                database=database,
                logger=logging.getLogger(__name__),
                storefronts=(source["scope"],),
                limit=10,
                episodes_per_podcast=8,
            )
        elif source["provider"] == "youtube":
            outcome = sync_youtube_discovery(
                database, queries=tuple(source["queries"]), scope=source["scope"]
            )
            if not outcome.episode_ids:
                raise RuntimeError("YouTube refresh produced no usable entries")
        elif source["provider"] == "xyzrank":
            sync_xyzrank(database)
        elif source["provider"] == "popularity":
            sync_xyzrank_popularity(database)
        elif source["provider"] == "editorial":
            return [
                asdict(result)
                for result in curate_topic_collections(
                    database,
                    load_topic_briefs(args.editorial_topics),
                )
            ]
        else:
            raise ValueError("Unsupported configured discovery source")

    if not args.editorial_only and not args.no_youtube:
        # Reuse the launchd tick and lock; never run two description batches together.
        with store.lock() as acquired:
            if acquired:
                outcome = YouTubeDescriptionRefresh(YouTubeDescriptionStore(database)).tick()
                print(json.dumps({"youtube_descriptions": outcome}), flush=True)
            else:
                print(json.dumps({"youtube_descriptions": "already_running"}), flush=True)
    if not args.descriptions_only:
        print(json.dumps(DiscoveryRefreshService(store, refresh).tick()))


if __name__ == "__main__":
    main()
