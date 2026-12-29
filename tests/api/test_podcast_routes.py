from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.jobs import JobManager
from podcast_news_lab.jobs.store import ProcessingJobStore
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from tests.api.support import seeded_client


def test_podcast_import_launches_metadata_only_refresh(
    tmp_path: Path, monkeypatch, public_feed_dns
) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "metadata-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/podcasts/import",
        json={
            "url": "https://example.com/feed.xml",
            "limit": 20,
            "podcast_id": 1,
            "visibility": "public",
        },
    )

    assert response.status_code == 200
    assert response.json()["job_id"] == "metadata-job"
    assert captured["kind"] == "IMPORT_PODCAST"
    assert captured["podcast_id"] == 1
    command = captured["command"]
    assert command[-1] == "--public-catalog"
    assert command[5:9] == [
        "--metadata-only",
        "--unfollowed",
        "--record-import",
        "--user-initiated-import",
    ]
    assert command[9] == "--import-request-id"
    assert len(command[10]) == 32


def test_private_podcast_import_stays_out_of_public_catalog_and_unfollowed(
    tmp_path: Path, monkeypatch, public_feed_dns
) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "private-metadata-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/podcasts/import",
        json={"url": "https://example.com/private-feed.xml", "limit": 20, "visibility": "private"},
    )

    assert response.status_code == 200
    assert response.json()["job_id"] == "private-metadata-job"
    command = captured["command"]
    assert command[5:9] == [
        "--metadata-only",
        "--unfollowed",
        "--record-import",
        "--user-initiated-import",
    ]
    assert command[9] == "--import-request-id"
    assert len(command[10]) == 32
    assert "--public-catalog" not in command


def test_a_browser_read_youtube_video_is_passed_to_the_import_job(
    tmp_path: Path, monkeypatch
) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "youtube-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)
    youtube = {
        "title": "一期节目",
        "author_name": "频道",
        "author_url": "https://evil.example/c",
        "thumbnail_url": "https://i.ytimg.com/vi/2reQut8WNGc/hqdefault.jpg",
    }
    response = client.post(
        "/api/podcasts/import",
        json={"url": "https://youtu.be/2reQut8WNGc", "visibility": "public", "youtube": youtube},
    )
    assert response.status_code == 200, response.text
    command = captured["command"]
    sent = json.loads(command[command.index("--youtube-metadata") + 1])
    assert sent == {
        "title": "一期节目",
        "author_name": "频道",
        "author_url": None,
        "thumbnail_url": "https://i.ytimg.com/vi/2reQut8WNGc/hqdefault.jpg",
    }
    assert command[-1] == "--public-catalog", "the local owner may publish"

    channel = client.post(
        "/api/podcasts/import",
        json={"url": "https://www.youtube.com/@channel", "youtube": {"title": "x"}},
    )
    assert channel.status_code == 400


def test_a_members_browser_read_youtube_import_stays_private(tmp_path: Path, monkeypatch) -> None:
    from tests.api.test_user_isolation import hosted_users

    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "member-youtube-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    alice, _bob, _database = hosted_users(tmp_path)
    response = alice.post(
        "/api/podcasts/import",
        json={
            "url": "https://www.youtube.com/watch?v=2reQut8WNGc",
            "visibility": "public",
            "youtube": {"title": "冒充的标题"},
        },
    )
    assert response.status_code == 200, response.text
    assert "--public-catalog" not in captured["command"]
    assert "--youtube-metadata" in captured["command"]


def test_library_refresh_launches_metadata_only_batch_job(tmp_path: Path, monkeypatch) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "refresh-library-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    response = client.post("/api/podcasts/refresh")

    assert response.status_code == 200
    assert response.json() == {"job_id": "refresh-library-job", "status": "PENDING"}
    assert captured["kind"] == "REFRESH_LIBRARY"
    assert captured["command"][-5:] == ["refresh-library", "--limit", "100", "--follower", "1"]


def test_library_refresh_joins_the_users_refresh_already_in_flight(
    tmp_path: Path, monkeypatch
) -> None:
    launched: list[list[str]] = []

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        launched.append(kwargs["command"])
        ProcessingJobStore(self.store.database).create(
            job_id="first-refresh",
            kind=kwargs["kind"],
            command=kwargs["command"],
            log_path=tmp_path / "first.log",
            episode_id=None,
            podcast_id=None,
        )
        return "first-refresh"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    assert client.post("/api/podcasts/refresh").json() == {
        "job_id": "first-refresh",
        "status": "PENDING",
    }
    assert client.post("/api/podcasts/refresh").json() == {
        "job_id": "first-refresh",
        "status": "RUNNING",
    }
    assert len(launched) == 1


def test_podcast_catalog_refresh_uses_public_only_boundary(tmp_path: Path, monkeypatch) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "catalog-refresh-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    response = client.post("/api/podcasts/1/catalog-refresh")

    assert response.status_code == 200
    assert response.json() == {"job_id": "catalog-refresh-job", "status": "PENDING"}
    assert captured["kind"] == "REFRESH_PODCAST_CATALOG"
    assert captured["podcast_id"] == 1
    assert captured["command"] is None
    assert callable(captured["after_success"])


def test_podcast_catalog_refresh_does_not_create_import_provenance(
    tmp_path: Path, monkeypatch
) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "catalog-refresh-job"

    refreshed_at = datetime(2026, 8, 31, tzinfo=UTC)
    refreshed_feed = FeedResult(
        podcast=PodcastRecord(
            apple_collection_id="123",
            title="测试播客",
            author="测试作者",
            description="更新说明",
            image_url=None,
            feed_url="https://example.com/feed.xml",
            resolved_at=refreshed_at,
            raw_lookup_json="{}",
        ),
        episodes=[
            EpisodeRecord(
                guid="catalog-refresh-episode",
                episode_key="catalog-refresh-episode",
                title="新节目",
                published_at=refreshed_at,
                description="新节目说明",
                duration_seconds=600,
                enclosure_url="https://example.com/new.mp3",
                enclosure_type="audio/mpeg",
                episode_url="https://example.com/new",
                rss_item_hash="catalog-refresh-hash",
            )
        ],
        requested_count=20,
        available_count=1,
    )
    monkeypatch.setattr(JobManager, "launch", fake_launch)
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.fetch_rss",
        lambda *args, **kwargs: refreshed_feed,
    )
    client = seeded_client(tmp_path)

    response = client.post("/api/podcasts/1/catalog-refresh")
    assert response.status_code == 200
    captured["after_success"]()

    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert connection.execute("SELECT COUNT(*) FROM episode_import_metadata").fetchone()[0] == 0
        assert (
            connection.execute(
                "SELECT following FROM user_podcast_state WHERE podcast_id=1"
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                """
            SELECT COUNT(*)
            FROM corpus_podcast_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE membership.podcast_id=1 AND corpus.slug='public'
            """
            ).fetchone()[0]
            == 1
        )


def test_podcast_catalog_refresh_returns_not_found(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    response = client.post("/api/podcasts/999/catalog-refresh")

    assert response.status_code == 404
