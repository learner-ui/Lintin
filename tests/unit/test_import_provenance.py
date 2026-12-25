from __future__ import annotations

from datetime import UTC, datetime

import pytest

from podcast_news_lab.config import AppConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.import_provenance import is_legacy_direct_import
from podcast_news_lab.pipelines import corpus
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord


def _feed() -> FeedResult:
    return FeedResult(
        podcast=PodcastRecord(
            title="Import fixture",
            feed_url="https://feeds.example.com/show.xml",
            resolved_at=datetime(2026, 8, 31, tzinfo=UTC),
        ),
        episodes=[
            EpisodeRecord(
                episode_key="fixture-episode",
                title="Fixture episode",
                published_at=datetime(2026, 8, 31, tzinfo=UTC),
                enclosure_url="https://cdn.example.com/episode.mp3",
                episode_url="https://example.com/episodes/fixture",
                rss_item_hash="fixture-hash",
            )
        ],
        requested_count=1,
        available_count=1,
    )


def test_legacy_import_classifier_only_accepts_concrete_episode_urls() -> None:
    assert is_legacy_direct_import("youtube", "https://www.youtube.com/watch?v=abc123")
    assert is_legacy_direct_import("xiaoyuzhou", "https://www.xiaoyuzhoufm.com/episode/e1")
    assert is_legacy_direct_import(
        "apple", "https://podcasts.apple.com/cn/podcast/show/id1?i=episode1"
    )
    assert is_legacy_direct_import("rss", "https://www.ximalaya.com/sound/123")
    assert not is_legacy_direct_import("youtube", "https://www.youtube.com/channel/c1")
    assert not is_legacy_direct_import("xiaoyuzhou", "https://www.xiaoyuzhoufm.com/podcast/p1")
    assert not is_legacy_direct_import("rss", "https://feeds.example.com/show.xml")


def test_metadata_pipeline_separates_system_and_user_import_provenance(
    tmp_path, monkeypatch
) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    config = AppConfig(storage=StorageConfig(root=tmp_path / "data", database=database.path))
    monkeypatch.setattr(corpus, "fetch_rss", lambda *args, **kwargs: _feed())
    url = "https://feeds.example.com/show.xml"

    corpus.ingest_metadata(
        url,
        1,
        config,
        database,
        follow_new=False,
        record_import=True,
    )
    with database.connect() as connection:
        system_row = connection.execute(
            "SELECT import_request_id, request_origin FROM episode_import_metadata"
        ).fetchone()
    assert dict(system_row) == {"import_request_id": None, "request_origin": "system"}

    corpus.ingest_metadata(
        url,
        1,
        config,
        database,
        follow_new=False,
        record_import=True,
        import_request_id="user-request-fixture",
        user_initiated_import=True,
    )
    # A later metadata-only refresh may update source fields, but it must not
    # erase the explicit user request fact.
    corpus.ingest_metadata(url, 1, config, database, follow_new=False)
    with database.connect() as connection:
        user_row = connection.execute(
            "SELECT import_request_id, request_origin FROM episode_import_metadata"
        ).fetchone()
    assert dict(user_row) == {
        "import_request_id": "user-request-fixture",
        "request_origin": "user",
    }


def test_user_origin_requires_recording_and_request_identity(tmp_path, monkeypatch) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    config = AppConfig(storage=StorageConfig(root=tmp_path / "data", database=database.path))
    monkeypatch.setattr(corpus, "fetch_rss", lambda *args, **kwargs: _feed())

    with pytest.raises(ValueError, match="record_import and an import request ID"):
        corpus.ingest_metadata(
            "https://feeds.example.com/show.xml",
            1,
            config,
            database,
            user_initiated_import=True,
        )
