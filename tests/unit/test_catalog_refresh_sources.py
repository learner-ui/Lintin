from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import Mock

import httpx
import pytest
import respx
from tenacity import wait_none

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.shownotes_store import EpisodeShownotesStore
from podcast_news_lab.episodes.shownotes_sync import EpisodeShownotesSyncService
from podcast_news_lab.feeds.external import ExternalSourceError
from podcast_news_lab.feeds.rss import fetch_rss_conditionally, parse_rss_bytes
from podcast_news_lab.library.apple_catalog_service import (
    AppleCatalogService,
    AppleCatalogUnavailable,
)
from podcast_news_lab.library.podcast_catalog_service import PodcastCatalogService
from podcast_news_lab.schemas import PodcastRecord

XML = b"""<rss version="2.0"><channel><title>Source</title><item>
<title>Latest</title><guid>stable-episode</guid>
<pubDate>Fri, 18 Sep 2026 00:00:00 GMT</pubDate>
<enclosure url="https://example.com/episode.mp3" type="audio/mpeg"/>
</item></channel></rss>"""


@pytest.mark.parametrize(
    "url,external",
    [
        ("https://www.xiaoyuzhoufm.com/podcast/example", True),
        ("https://www.youtube.com/channel/example", True),
        ("https://www.youtube.com/watch?v=m9YZsVt85pM", True),
        ("https://example.com/feed.xml", False),
    ],
)
def test_refresh_dispatch_identity_and_atomic_failure(tmp_path: Path, url: str, external: bool):
    database = Database(tmp_path / "catalog.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="Original",
            feed_url=url,
            resolved_at=datetime.now(UTC),
            apple_collection_id="123",
        )
    )
    database.initialize_podcast_state(podcast_id, following=False)
    calls = []
    feed = parse_rss_bytes(XML, "https://example.com/canonical.xml", 3)

    def fetch(source, **kwargs):
        calls.append((source, kwargs))
        assert kwargs.get("limit" if external else "requested_count") == 3
        return feed

    def wrong_fetch(*args, **kwargs):
        pytest.fail("wrong provider selected")

    notes_sync = Mock()
    service = AppleCatalogService(
        database,
        shownotes_sync=notes_sync,
        external_fetcher=fetch if external else wrong_fetch,
        feed_fetcher=wrong_fetch if external else fetch,
    )
    captured = {}

    def launch(**kwargs):
        captured.update(kwargs)
        return "job"

    catalog = PodcastCatalogService(
        database, launch_job=launch, project_root=tmp_path, catalog_refresh=service.refresh_existing
    )
    for _ in range(2):
        catalog.refresh_catalog(podcast_id=podcast_id, limit=3)
        captured["after_success"]()
    assert len(calls) == 2
    assert notes_sync.sync.call_count == 2
    assert notes_sync.sync.call_args.kwargs["podcast_id"] == podcast_id
    assert len(notes_sync.sync.call_args.kwargs["episode_ids"]) == 1

    def snapshot():
        with database.connect() as connection:
            return {
                table: [tuple(row) for row in connection.execute(f"SELECT * FROM {table}")]
                for table in (
                    "podcasts",
                    "episodes",
                    "user_podcast_state",
                    "episode_import_metadata",
                    "corpus_episode_memberships",
                )
            }

    before = snapshot()
    assert len(before["podcasts"]) == len(before["episodes"]) == 1
    assert before["episode_import_metadata"] == []
    with database.connect() as connection:
        row = connection.execute(
            "SELECT id, feed_url, apple_collection_id FROM podcasts"
        ).fetchone()
        assert tuple(row) == (podcast_id, url, "123")
        assert connection.execute("SELECT following FROM user_podcast_state").fetchone()[0] == 0
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM corpus_episode_memberships m "
                "JOIN search_corpora c ON c.id=m.corpus_id WHERE c.slug='library'"
            ).fetchone()[0]
            == 0
        )

    def fail(*args, **kwargs):
        raise ExternalSourceError("upstream unavailable")

    service.external_fetcher = service.feed_fetcher = fail
    with pytest.raises(AppleCatalogUnavailable, match="upstream unavailable"):
        service.refresh_existing(podcast_id)
    assert snapshot() == before
    service.external_fetcher = service.feed_fetcher = lambda *a, **k: feed.model_copy(
        update={"episodes": []}
    )
    with pytest.raises(AppleCatalogUnavailable, match="已有内容已保留"):
        service.refresh_existing(podcast_id)
    assert snapshot() == before


@pytest.mark.parametrize("status,attempts", [(502, 2), (503, 2), (504, 2), (403, 1), (404, 1)])
@respx.mock
def test_rss_transient_status_retry(status: int, attempts: int, public_feed_dns):
    route = respx.get("https://example.com/feed.xml").mock(
        side_effect=[
            httpx.Response(status),
            httpx.Response(200, content=XML),
        ]
    )
    fetch = fetch_rss_conditionally.retry_with(wait=wait_none())
    if attempts == 1:
        with pytest.raises(httpx.HTTPStatusError):
            fetch("https://example.com/feed.xml", 3)
    else:
        assert len(fetch("https://example.com/feed.xml", 3).feed.episodes) == 1
    assert route.call_count == attempts


@respx.mock
def test_rss_retry_exhaustion_is_bounded(public_feed_dns):
    route = respx.get("https://example.com/feed.xml").respond(503)
    with pytest.raises(httpx.HTTPStatusError):
        fetch_rss_conditionally.retry_with(wait=wait_none())("https://example.com/feed.xml", 3)
    assert route.call_count == 4


def test_catalog_refresh_enriches_detail_without_overwriting_list_description(tmp_path):
    database = Database(tmp_path / "catalog.sqlite3")
    database.migrate()
    url = "https://www.xiaoyuzhoufm.com/podcast/example"
    detail_url = "https://www.xiaoyuzhoufm.com/episode/example"
    feed = parse_rss_bytes(XML, url, 1)
    feed.episodes[0].episode_url = detail_url
    feed.episodes[0].duration_seconds = 600
    feed.episodes[0].description = "Original list description"
    feed.episodes[0].image_url = "https://image.xyzcdn.net/episode.png"
    podcast_id = database.upsert_podcast(feed.podcast)
    rich = feed.model_copy(
        update={
            "episodes": [
                feed.episodes[0].model_copy(
                    update={
                        "description": '<p>Original list description</p><img src="https://image.xyzcdn.net/detail.png">'
                    }
                )
            ]
        }
    )
    service = AppleCatalogService(
        database,
        external_fetcher=lambda *a, **k: feed,
        shownotes_sync=EpisodeShownotesSyncService(
            EpisodeShownotesStore(database),
            fetcher=lambda source, *a, **k: rich if source == detail_url else feed,
        ),
    )
    service.refresh_existing(podcast_id)
    with database.connect() as connection:
        row = connection.execute("SELECT * FROM episodes").fetchone()
        assert row["image_url"] == feed.episodes[0].image_url
        assert row["description"] == "Original list description"
        assert (
            "detail.png"
            in connection.execute(
                "SELECT shownotes_html FROM episode_shownotes_sources"
            ).fetchone()[0]
        )
        assert connection.execute("SELECT COUNT(*) FROM episode_import_metadata").fetchone()[0] == 0
