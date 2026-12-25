"""Audit/append older public RSS metadata to a verified existing podcast.

Explicit maintainer operation; no automatic title-based source substitution.
Does not replace any existing episode, podcast metadata, or library membership.
"""

from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from podcast_news_lab.db import Database
from podcast_news_lab.feeds.history_identity import select_history
from podcast_news_lab.feeds.rss import fetch_rss
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--podcast-id", type=int, required=True)
    parser.add_argument("--source", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    database = Database(args.database)
    with database.connect() as connection:
        row = connection.execute("SELECT * FROM podcasts WHERE id=?", (args.podcast_id,)).fetchone()
        if row is None:
            raise ValueError("Podcast not found")
        podcast = PodcastRecord.model_validate(dict(row))
        original = [
            dict(row)
            for row in connection.execute(
                "SELECT * FROM episodes WHERE podcast_id=?", (args.podcast_id,)
            )
        ]
    source = fetch_rss(args.source, requested_count=500, timeout_seconds=40)
    selected, anchors = select_history(
        podcast, [EpisodeRecord.model_validate(row) for row in original], source
    )
    report = {
        "podcast_id": args.podcast_id,
        "source": args.source,
        "source_count": len(source.episodes),
        "anchor_count": anchors,
        "existing_count": len(original),
        "append_count": len(selected),
        "applied": False,
    }
    if args.apply and selected:
        backup = (
            args.database.parent
            / "backups"
            / (f"before-podcast-history-{datetime.now(UTC).strftime('%Y%m%dT%H%M%S%fZ')}.sqlite3")
        )
        backup.parent.mkdir(parents=True, exist_ok=True)
        with database.connect() as connection, sqlite3.connect(backup) as target:
            connection.backup(target)
        # The catalog store is the only writer. Selected records are strictly
        # older/unseen; retaining the original PodcastRecord pins its identity.
        result = SQLitePublicCorpusStore(database).sync_catalog(
            source.model_copy(update={"podcast": podcast, "episodes": selected}),
            discovery_source=f"verified-history-rss:{args.source}",
            processing_policy="metadata_only",
        )
        with database.connect() as connection:
            for before in original:
                after = dict(
                    connection.execute(
                        "SELECT * FROM episodes WHERE id=?", (before["id"],)
                    ).fetchone()
                )
                if before != after:
                    raise RuntimeError("Existing episode changed; inspect backup before proceeding")
        report.update(applied=True, backup=str(backup), episode_ids=result.episode_ids)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
