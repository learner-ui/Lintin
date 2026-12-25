from __future__ import annotations

import json
import logging
from types import SimpleNamespace

import click
import typer

import podcast_news_lab.cli as cli
from podcast_news_lab.db import Database


def test_metadata_only_fetch_syncs_richer_shownotes_after_user_import(
    monkeypatch,
    capsys,
) -> None:
    rows = [
        {
            "id": 4258,
            "podcast_id": 1,
            "guid": "episode-4258",
            "title": "新节目",
            "published_at": "2026-09-03T23:00:00+00:00",
            "duration_seconds": 967,
        }
    ]
    feed = SimpleNamespace(
        podcast=SimpleNamespace(feed_url="https://example.com/feed.xml"),
        requested_count=20,
        available_count=20,
    )
    sync_payload = {
        "podcast_id": 1,
        "status": "complete",
        "updated_episode_ids": [4258],
    }
    captured: dict[str, object] = {}

    def fake_ingest_metadata(url, limit, config, database, **kwargs):  # noqa: ANN001
        captured.update(url=url, limit=limit, config=config, database=database, **kwargs)
        return feed, rows, "run-1", 9

    def fake_sync_shownotes(rt, selected_feed, selected_rows):  # noqa: ANN001
        assert selected_feed is feed
        assert selected_rows is rows
        assert rt.database == "database"
        return SimpleNamespace(as_dict=lambda: sync_payload)

    class FakeDownloadManager:
        def __init__(self, *args) -> None:  # noqa: ANN002
            del args

        @staticmethod
        def estimate(selected_rows):  # noqa: ANN001, ANN205
            assert selected_rows is rows
            return {"estimated_bytes": 0}

    monkeypatch.setattr(cli, "ingest_metadata", fake_ingest_metadata)
    monkeypatch.setattr(cli, "_sync_episode_shownotes", fake_sync_shownotes)
    monkeypatch.setattr(cli, "DownloadManager", FakeDownloadManager)
    context = typer.Context(click.Command("test"))
    context.obj = SimpleNamespace(
        database="database",
        config=SimpleNamespace(
            storage=SimpleNamespace(root="storage"),
            download="download-config",
        ),
        logger=logging.getLogger("test-fetch-shownotes-sync"),
    )

    cli.fetch(
        context,
        "https://example.com/feed.xml",
        limit=20,
        dry_run=False,
        metadata_only=True,
        unfollowed=True,
        record_import=True,
        public_catalog=False,
        import_request_id="request-1",
        user_initiated_import=True,
    )

    assert captured == {
        "url": "https://example.com/feed.xml",
        "limit": 20,
        "config": context.obj.config,
        "database": "database",
        "follow_new": False,
        "record_import": True,
        "public_catalog": False,
        "import_request_id": "request-1",
        "user_initiated_import": True,
        "youtube_metadata": None,
    }
    payload = json.loads(capsys.readouterr().out)
    assert payload["shownotes_sync"] == sync_payload
    assert payload["episodes"] == [
        {
            "id": 4258,
            "guid": "episode-4258",
            "title": "新节目",
            "published_at": "2026-09-03T23:00:00+00:00",
            "duration_seconds": 967,
        }
    ]


def test_refresh_library_only_ingests_explicitly_followed_sources(
    tmp_path,
    monkeypatch,
    capsys,
) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    with database.connect() as connection:
        connection.executemany(
            """
            INSERT INTO podcasts(id, title, feed_url, resolved_at)
            VALUES (?, ?, ?, '2026-08-26T00:00:00+00:00')
            """,
            (
                (1, "主动关注", "https://example.com/followed.xml"),
                (2, "没有状态", "https://example.com/discovered.xml"),
                (3, "明确取消", "https://example.com/unfollowed.xml"),
            ),
        )
        connection.executemany(
            """
            INSERT INTO user_podcast_state(user_id,
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES (1, ?, 0, 0, ?, '2026-08-26T00:00:00+00:00')
            """,
            ((1, 1), (3, 0)),
        )
        connection.execute(
            """
            INSERT INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            )
            SELECT id, 3, 'legacy-library', '2026-08-01', '2026-08-01'
            FROM search_corpora WHERE slug='library'
            """
        )

    ingested: list[str] = []
    synced: list[tuple[str, list[dict[str, int]]]] = []

    def fake_ingest_metadata(url, limit, config, selected_database, *, follow_new):  # noqa: ANN001
        assert limit == 100
        assert selected_database is database
        assert follow_new is False, "a refresh must not make the runner follow the source"
        ingested.append(url)
        return (
            SimpleNamespace(podcast=SimpleNamespace(feed_url=url)),
            [{"id": 101, "podcast_id": 1}],
            "run",
            1,
        )

    sync_payload = {
        "podcast_id": 1,
        "status": "complete",
        "updated_episode_ids": [101],
    }

    def fake_sync_shownotes(rt, feed, rows):  # noqa: ANN001
        assert rt.database is database
        synced.append((feed.podcast.feed_url, rows))
        return SimpleNamespace(status="complete", as_dict=lambda: sync_payload)

    monkeypatch.setattr(cli, "ingest_metadata", fake_ingest_metadata)
    monkeypatch.setattr(cli, "_sync_episode_shownotes", fake_sync_shownotes)
    context = typer.Context(click.Command("test"))
    context.obj = SimpleNamespace(
        database=database,
        config=object(),
        logger=logging.getLogger("test-refresh-library"),
    )

    cli.refresh_library(context, limit=100, follower=None)

    assert ingested == ["https://example.com/followed.xml"]
    assert synced == [("https://example.com/followed.xml", [{"id": 101, "podcast_id": 1}])]
    assert json.loads(capsys.readouterr().out) == {
        "refreshed": [1],
        "failures": [],
        "shownotes_sync": [sync_payload],
        "metadata_only": True,
    }


def test_refresh_library_for_one_follower_reads_only_that_users_sources(
    tmp_path,
    monkeypatch,
    capsys,
) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    with database.connect() as connection:
        connection.execute(
            "INSERT INTO users(id, email, created_at) VALUES (2, 'b@example.com', '2026-10-26')"
        )
        connection.executemany(
            """
            INSERT INTO podcasts(id, title, feed_url, resolved_at)
            VALUES (?, ?, ?, '2026-10-26T00:00:00+00:00')
            """,
            ((1, "我的", "https://example.com/mine.xml"), (2, "别人的", "https://example.com/b.xml")),
        )
        connection.executemany(
            """
            INSERT INTO user_podcast_state(user_id,
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES (?, ?, 0, 0, 1, '2026-10-26T00:00:00+00:00')
            """,
            ((1, 1), (2, 2)),
        )
    ingested: list[str] = []

    def fake_ingest_metadata(url, limit, config, selected_database, *, follow_new):  # noqa: ANN001
        assert follow_new is False
        ingested.append(url)
        return SimpleNamespace(podcast=SimpleNamespace(feed_url=url)), [], "run", 0

    monkeypatch.setattr(cli, "ingest_metadata", fake_ingest_metadata)
    monkeypatch.setattr(cli, "_sync_episode_shownotes", lambda rt, feed, rows: None)
    context = typer.Context(click.Command("test"))
    context.obj = SimpleNamespace(
        database=database, config=object(), logger=logging.getLogger("test-refresh-mine")
    )

    cli.refresh_library(context, limit=100, follower=1)
    assert ingested == ["https://example.com/mine.xml"]

    ingested.clear()
    cli.refresh_library(context, limit=100, follower=None)
    assert ingested == ["https://example.com/mine.xml", "https://example.com/b.xml"]
    capsys.readouterr()
