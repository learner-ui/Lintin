from datetime import UTC, datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.api import create_discovery_router
from podcast_news_lab.discovery.contracts import DiscoveryPodcast
from podcast_news_lab.discovery.language_store import DiscoveryLanguageStore
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.feeds.rss import parse_rss_bytes
from podcast_news_lab.schemas import PodcastRecord


def test_declared_language_filter_and_missing_metadata(tmp_path, monkeypatch):
    database = Database(tmp_path / "language.sqlite3")
    database.migrate()
    assert database.migrate() == []
    items = []
    for language in ("en-US", "zh-cn", "zh-Hant", None, "ja"):
        podcast = PodcastRecord(
            title="中文标题并不代表中文节目",
            language=language,
            feed_url=f"https://example.com/{language}",
            resolved_at=datetime.now(UTC),
        )
        podcast_id = database.upsert_podcast(podcast)
        # A metadata-only refresh lacking language must not erase the known fact.
        database.upsert_podcast(podcast.model_copy(update={"language": None}))
        items.append(
            DiscoveryPodcast(
                id=podcast_id,
                title=podcast.title,
                author=None,
                image_url=None,
                feed_url=podcast.feed_url,
                episode_count=1,
                latest_published_at=None,
                category=None,
                rank=len(items) + 1,
            )
        )
    source = tuple(items)
    store = DiscoveryLanguageStore(database)
    assert store.filter(source, "all") == source
    assert store.filter(source, "en") == source[:1]
    assert store.filter(source, "zh") == source[1:3]
    assert store.filter(source, "ko") == ()
    monkeypatch.setattr(SQLiteDiscoveryStore, "popular_podcasts", lambda *a, **k: source)
    app = FastAPI()
    app.include_router(create_discovery_router(database))
    with TestClient(app) as client:
        response = client.get("/api/discovery/podcasts?language=zh")
        assert response.status_code == 200
        assert [item["id"] for item in response.json()] == [source[1].id, source[2].id]
        assert client.get("/api/discovery/podcasts?language=invalid").status_code == 422
        assert len(client.get("/api/discovery/podcasts").json()) == 5


def test_rss_language_is_normalized_without_guessing():
    xml = b"""<rss version="2.0"><channel><title>English title</title>
    <language>ZH_cn</language><item><title>Episode</title><guid>one</guid>
    <pubDate>Wed, 03 Jun 2026 08:00:00 +0800</pubDate>
    <enclosure url="https://example.com/one.mp3" type="audio/mpeg"/>
    </item></channel></rss>"""
    assert (
        parse_rss_bytes(xml, "https://example.com/rss", requested_count=1).podcast.language
        == "zh-cn"
    )
    unknown = xml.replace(b"<language>ZH_cn</language>", b"")
    assert (
        parse_rss_bytes(unknown, "https://example.com/rss", requested_count=1).podcast.language
        is None
    )
