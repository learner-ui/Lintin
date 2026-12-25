from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from podcast_news_lab.feeds.apple import AppleResolution
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from tests.api.support import seeded_client


def _directory_feed() -> FeedResult:
    published_at = datetime(2026, 8, 30, tzinfo=UTC)
    return FeedResult(
        podcast=PodcastRecord(
            apple_collection_id="456",
            title="目录播客",
            author="目录作者",
            description="目录说明",
            image_url="https://example.com/directory.jpg",
            feed_url="https://example.com/directory.xml",
            resolved_at=published_at,
            raw_lookup_json="{}",
        ),
        episodes=[
            EpisodeRecord(
                guid="directory-episode-1",
                episode_key="directory-episode-1",
                title="目录节目",
                published_at=published_at,
                description="目录节目说明",
                duration_seconds=1800,
                enclosure_url="https://example.com/directory.mp3",
                enclosure_type="audio/mpeg",
                episode_url="https://example.com/directory-episode",
                rss_item_hash="directory-rss-hash",
            )
        ],
        requested_count=500,
        available_count=1,
    )


def test_catalog_podcast_resolve_is_public_only_and_idempotent(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    apple = AppleResolution(
        collection_id="456",
        feed_url="https://example.com/directory.xml",
        title="目录播客",
        author="目录作者",
        resolved_at=datetime(2026, 8, 30, tzinfo=UTC),
        raw_json="{}",
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.resolve_apple_url",
        lambda value, timeout_seconds=30: apple,
    )

    def initial_feed(*args, **kwargs):
        assert kwargs["requested_count"] == 20
        return _directory_feed()

    monkeypatch.setattr("podcast_news_lab.library.apple_catalog_service.fetch_rss", initial_feed)
    client = seeded_client(tmp_path)

    first = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "podcast", "collection_id": "456"},
    )
    second = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "podcast", "collection_id": "456"},
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["podcast_id"] == first.json()["podcast_id"]
    assert first.json()["episode_id"] is None
    assert first.json()["episode_count"] == 1
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        podcast_id = int(first.json()["podcast_id"])
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM podcasts WHERE apple_collection_id='456'"
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM episodes WHERE podcast_id=?", (podcast_id,)
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                """
            SELECT COUNT(*)
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            JOIN episodes episode ON episode.id=membership.episode_id
            WHERE episode.podcast_id=? AND corpus.slug='public'
            """,
                (podcast_id,),
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                """
            SELECT COUNT(*)
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            JOIN episodes episode ON episode.id=membership.episode_id
            WHERE episode.podcast_id=? AND corpus.slug='library'
            """,
                (podcast_id,),
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM user_podcast_state WHERE podcast_id=?", (podcast_id,)
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                """
            SELECT COUNT(*) FROM episode_import_metadata metadata
            JOIN episodes episode ON episode.id=metadata.episode_id
            WHERE episode.podcast_id=?
            """,
                (podcast_id,),
            ).fetchone()[0]
            == 0
        )
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 0


def test_catalog_episode_resolve_returns_public_episode_without_import_fact(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    apple = AppleResolution(
        collection_id="456",
        feed_url="https://example.com/directory.xml",
        title="目录播客",
        author="目录作者",
        resolved_at=datetime(2026, 8, 30, tzinfo=UTC),
        raw_json="{}",
    )
    target_feed = _directory_feed()
    target_feed = target_feed.model_copy(
        update={
            "episodes": [
                target_feed.episodes[0].model_copy(
                    update={"title": "RSS 中的另一集", "episode_key": "rss-other"}
                )
            ]
        }
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.resolve_apple_url",
        lambda value, timeout_seconds=30: apple,
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.fetch_rss",
        lambda *args, **kwargs: target_feed,
    )
    monkeypatch.setattr(
        "podcast_news_lab.discovery.apple_directory.AppleDirectoryClient.lookup_episode",
        lambda self, **kwargs: type(
            "Episode",
            (),
            {
                "track_id": "789",
                "collection_id": "456",
                "title": "Apple 目录目标集",
                "podcast_title": "目录播客",
                "published_at": "2026-08-29T12:00:00Z",
                "description": "目标集说明",
                "duration_seconds": 900.0,
                "image_url": None,
                "apple_url": "https://podcasts.apple.com/cn/podcast/id456?i=789",
                "enclosure_url": "https://example.com/target.mp3",
                "feed_url": "https://example.com/directory.xml",
                "podcast_apple_url": "https://podcasts.apple.com/cn/podcast/id456",
            },
        )(),
    )
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "episode", "collection_id": "456", "track_id": "789"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["podcast_id"] > 1
    assert payload["episode_id"] is not None
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        episode_id = int(payload["episode_id"])
        assert connection.execute(
            "SELECT podcast_id, title FROM episodes WHERE id=?", (episode_id,)
        ).fetchone() == (payload["podcast_id"], "Apple 目录目标集")
        assert connection.execute(
            """
            SELECT corpus.slug
            FROM corpus_episode_memberships membership
            JOIN search_corpora corpus ON corpus.id=membership.corpus_id
            WHERE membership.episode_id=?
            """,
            (episode_id,),
        ).fetchall() == [("public",)]
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM episode_import_metadata WHERE episode_id=?",
                (episode_id,),
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM processing_jobs WHERE episode_id=?", (episode_id,)
            ).fetchone()[0]
            == 0
        )


def test_catalog_resolve_rejects_incomplete_episode_identity(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "episode", "collection_id": "456"},
    )

    assert response.status_code == 422


def test_catalog_provider_failure_publishes_no_partial_rows(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    apple = AppleResolution(
        collection_id="456",
        feed_url="https://example.com/directory.xml",
        title="目录播客",
        author=None,
        resolved_at=datetime(2026, 8, 30, tzinfo=UTC),
        raw_json="{}",
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.resolve_apple_url",
        lambda value, timeout_seconds=30: apple,
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.fetch_rss",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("RSS unavailable")),
    )
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "podcast", "collection_id": "456"},
    )

    assert response.status_code == 502
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM podcasts WHERE apple_collection_id='456'"
            ).fetchone()[0]
            == 0
        )


def test_catalog_resolve_refuses_an_advert_listed_as_a_podcast(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pitch = "资讯热度长效升温，搭载在线全自动下单提升德庆资讯内容点赞数据"
    apple = AppleResolution(
        collection_id="6803021900",
        feed_url="https://feed.firstory.me/rss/user/spam",
        title=pitch,
        author=pitch,
        resolved_at=datetime(2026, 10, 26, tzinfo=UTC),
        raw_json='{"trackCount": 5}',
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.resolve_apple_url",
        lambda value, timeout_seconds=30: apple,
    )
    fetched: list[str] = []
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.fetch_rss",
        lambda url, **kwargs: fetched.append(url) or _directory_feed(),
    )
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "podcast", "collection_id": "6803021900"},
    )

    assert response.status_code == 400
    assert fetched == [], "the advert's feed is never read"
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        stored = connection.execute("SELECT COUNT(*) FROM podcasts WHERE title=?", (pitch,))
        assert stored.fetchone()[0] == 0
