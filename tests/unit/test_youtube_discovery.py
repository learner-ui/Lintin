from __future__ import annotations

from pathlib import Path

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.discovery.youtube import (
    UNKNOWN_YOUTUBE_PUBLISHED_AT,
    sync_youtube_discovery,
)


def test_youtube_discovery_is_metadata_only_auditable_and_mixed(tmp_path: Path) -> None:
    database = Database(tmp_path / "youtube.sqlite3")
    database.migrate()

    def extractor(query: str, limit: int):
        del limit
        suffix = "agent" if "Agent" in query else "health"
        return {
            "entries": [
                {
                    "id": f"video-{suffix}",
                    "title": f"{query} conversation",
                    "channel": f"Channel {suffix}",
                    "channel_id": f"channel-{suffix}",
                    "timestamp": 1787356800,
                    "duration": 900,
                    "view_count": 1200,
                    "thumbnail": f"https://img.example/{suffix}.jpg",
                },
                {
                    "id": f"video-{suffix}-unknown-date",
                    "title": f"{query} undated conversation",
                    "channel": f"Channel {suffix}",
                    "channel_id": f"channel-{suffix}",
                    "duration": 300,
                    "view_count": 800,
                    "thumbnail": f"https://img.example/{suffix}-undated.jpg",
                },
            ]
        }

    outcome = sync_youtube_discovery(
        database,
        queries=("AI Agent podcast", "Health podcast"),
        results_per_query=2,
        limit=4,
        extractor=extractor,
    )

    assert len(outcome.episode_ids) == 4
    with database.connect() as connection:
        snapshot = connection.execute(
            "SELECT provider, item_count, query_json FROM discovery_episode_snapshots"
        ).fetchone()
        assert snapshot["provider"] == "youtube-yt-dlp-search"
        assert snapshot["item_count"] == 4
        assert "AI Agent podcast" in snapshot["query_json"]
        assert connection.execute("SELECT COUNT(*) FROM artifacts").fetchone()[0] == 0
        assert connection.execute(
            "SELECT COUNT(*) FROM episode_import_metadata WHERE source_type='youtube'"
        ).fetchone()[0] == 4
        undated = connection.execute(
            "SELECT published_at FROM episodes WHERE episode_key LIKE '%unknown-date' LIMIT 1"
        ).fetchone()
        assert undated["published_at"] == UNKNOWN_YOUTUBE_PUBLISHED_AT.isoformat()
        assert connection.execute(
            """
            SELECT COUNT(*) FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE corpus.slug='library'
            """
        ).fetchone()[0] == 0

    popular = SQLiteDiscoveryStore(database).popular_episodes(limit=10)
    assert [item.id for item in popular] == list(outcome.episode_ids)
    assert all(item.source_provider == "youtube-yt-dlp-search" for item in popular)
    assert all(item.processing_status == "CATALOGED" for item in popular)

    # Search cards are partial metadata and must never erase a watch-page import.
    with database.transaction() as connection:
        connection.execute(
            "UPDATE episodes SET description=? WHERE id=?",
            ("Complete publisher description\n\nChapter list", outcome.episode_ids[0]),
        )
        connection.execute(
            "UPDATE podcasts SET image_url=?,description=?",
            ("https://example.test/channel-avatar.jpg", "Full channel notes"),
        )
    sync_youtube_discovery(
        database,
        queries=("AI Agent podcast", "Health podcast"),
        results_per_query=2,
        limit=4,
        extractor=extractor,
    )
    with database.connect() as connection:
        assert all(
            row[0] == "https://example.test/channel-avatar.jpg" and row[1] == "Full channel notes"
            for row in connection.execute("SELECT image_url,description FROM podcasts")
        )
        assert all(row[0] for row in connection.execute("SELECT image_url FROM episodes"))
        assert connection.execute(
            "SELECT description FROM episodes WHERE id=?", (outcome.episode_ids[0],)
        ).fetchone()[0] == "Complete publisher description\n\nChapter list"
