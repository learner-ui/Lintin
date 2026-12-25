from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from podcast_news_lab.db import Database
from podcast_news_lab.library.catalog_history_api import create_catalog_history_router
from podcast_news_lab.library.catalog_history_service import CatalogHistoryService
from podcast_news_lab.library.catalog_history_sources import CatalogHistorySources
from podcast_news_lab.library.catalog_history_store import CatalogHistoryStore, HistoryBusy
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore


@pytest.fixture
def setup(tmp_path):
    db = Database(tmp_path / "test.sqlite3")
    db.migrate()
    podcast = PodcastRecord(
        title="History Show",
        author="Author",
        feed_url="https://example.com/feed",
        resolved_at=datetime.now(UTC),
    )
    episodes = [
        EpisodeRecord(
            episode_key=f"ep-{i}",
            title=f"Episode {i}",
            published_at=datetime(2026, 9, 18, tzinfo=UTC) - timedelta(days=i),
            description=f"Rich original {i}",
            duration_seconds=100 + i,
            enclosure_url=f"https://example.com/{i}.mp3",
            rss_item_hash=str(i),
        )
        for i in range(65)
    ]
    feed = FeedResult(podcast=podcast, episodes=episodes, requested_count=10000, available_count=65)
    seeded = SQLitePublicCorpusStore(db).sync_catalog(
        feed.model_copy(update={"episodes": episodes[:20]}), processing_policy="metadata_only"
    )
    rss = Mock(return_value=feed)
    store = CatalogHistoryStore(db)
    service = CatalogHistoryService(store, CatalogHistorySources(rss=rss))
    return db, seeded.podcast_id, episodes, feed, rss, store, service


def test_rss_lazy_batches_cache_replay_and_preserve(setup):
    db, pid, episodes, feed, rss, store, service = setup
    with db.connect() as c:
        original = [dict(r) for r in c.execute("SELECT * FROM episodes")]
        podcast = dict(c.execute("SELECT * FROM podcasts WHERE id=?", (pid,)).fetchone())
    assert service.status(pid) == {"status": "unknown", "has_more": True}
    rss.assert_not_called()
    a = service.load(pid, "first")
    assert a == {"added": 20, "status": "more", "has_more": True}
    assert service.load(pid, "first") == a
    assert service.load(pid, "second")["added"] == 20
    assert service.load(pid, "third") == {"added": 5, "status": "exhausted", "has_more": False}
    assert service.load(pid, "fourth")["added"] == 0
    assert rss.call_count == 1
    with db.connect() as c:
        assert c.execute("SELECT count(*) FROM episodes").fetchone()[0] == 65
        for row in original:
            assert (
                dict(c.execute("SELECT * FROM episodes WHERE id=?", (row["id"],)).fetchone()) == row
            )
        assert dict(c.execute("SELECT * FROM podcasts WHERE id=?", (pid,)).fetchone()) == podcast
        assert c.execute("SELECT count(*) FROM user_episode_state").fetchone()[0] == 0
        assert (
            c.execute(
                "SELECT count(*) FROM corpus_episode_memberships "
                "WHERE corpus_id=(SELECT id FROM search_corpora WHERE slug='library')"
            ).fetchone()[0]
            == 0
        )


def test_failure_retry_and_lease_recovery(setup):
    db, pid, _, _, rss, store, service = setup
    token, _ = store.claim(pid, "held")
    with pytest.raises(HistoryBusy):
        service.load(pid, "concurrent")
    store.fail(pid, token, "cancelled")
    rss.side_effect = RuntimeError("provider offline")
    with pytest.raises(RuntimeError):
        service.load(pid, "retry")
    assert store.state(pid)["lease_token"] is None
    assert store.state(pid)["error_message"] == "provider offline"
    rss.side_effect = None
    assert service.load(pid, "retry")["added"] == 20
    with db.transaction() as c:
        c.execute(
            "UPDATE podcast_catalog_history SET lease_token='expired',lease_until='2000-01-01' "
            "WHERE podcast_id=?",
            (pid,),
        )
    assert service.load(pid, "after-expiration")["added"] == 20


def test_api_get_no_fetch_and_post_idempotency_validation(setup):
    _, pid, _, _, rss, _, service = setup
    app = FastAPI()
    app.include_router(create_catalog_history_router(service))
    client = TestClient(app)
    assert client.get(f"/api/podcasts/{pid}/catalog-history").json()["has_more"]
    rss.assert_not_called()
    assert (
        client.post(f"/api/podcasts/{pid}/catalog-history", json={"request_key": "a/b"}).status_code
        == 422
    )
    r = client.post(f"/api/podcasts/{pid}/catalog-history", json={"request_key": "request1"})
    assert r.status_code == 200 and r.json()["added"] == 20
    assert (
        client.post(f"/api/podcasts/{pid}/catalog-history", json={"request_key": "request1"}).json()
        == r.json()
    )
    assert client.get("/api/podcasts/999/catalog-history").status_code == 404


def test_xiaoyuzhou_rss_requires_anchors_and_handles_single_import(setup):
    _, _, episodes, feed, _, _, _ = setup
    podcast = feed.podcast.model_copy(
        update={"feed_url": "https://www.xiaoyuzhoufm.com/podcast/abc"}
    )
    public = feed.model_copy(update={"podcast": podcast, "episodes": episodes[:15]})
    directory = Mock()
    directory.search_podcasts.return_value = [
        SimpleNamespace(feed_url=feed.podcast.feed_url, title=podcast.title)
    ]
    sources = CatalogHistorySources(
        rss=Mock(return_value=feed), xiaoyuzhou=Mock(return_value=public), directory=directory
    )
    selected, url, kind, _, terminal, _ = sources.fetch(podcast, [episodes[0]], {})
    assert kind == "verified_rss" and len(selected) == 64 and terminal == "exhausted"
    wrong = feed.model_copy(
        update={"episodes": [e.model_copy(update={"duration_seconds": 999}) for e in episodes]}
    )
    sources.rss = Mock(return_value=wrong)
    selected, _, kind, _, terminal, _ = sources.fetch(podcast, [episodes[0]], {})
    assert kind == "xiaoyuzhou" and terminal == "limited" and len(selected) == 14


def test_youtube_bounded_range_skips_known_pages_and_never_crawls_all(setup):
    _, pid, episodes, feed, _, store, _ = setup
    with store.database.transaction() as c:
        c.execute(
            "UPDATE podcasts SET feed_url='https://www.youtube.com/channel/UCtest' WHERE id=?",
            (pid,),
        )
    calls = []

    def youtube(url, offset):
        calls.append(offset)
        return feed.model_copy(update={"episodes": episodes[offset : offset + 21]})

    service = CatalogHistoryService(store, CatalogHistorySources(youtube=youtube))
    assert service.load(pid, "yt")["added"] == 20
    assert calls == [0, 20]
    # No progress is bounded to three provider calls per explicit request.
    other = CatalogHistoryService(
        store,
        CatalogHistorySources(
            youtube=lambda *args: feed.model_copy(update={"episodes": episodes[:21]})
        ),
    )
    assert other.load(pid, "bounded") == {"added": 0, "has_more": True, "status": "more"}
    assert store.state(pid)["source_offset"] == 100


def test_failure_rolls_back_catalog_and_cache_together(setup, monkeypatch):
    db, pid, _, _, _, store, service = setup
    original = SQLitePublicCorpusStore.sync_catalog

    def fail_after_insert(self, *args, **kwargs):
        original(self, *args, **kwargs)
        raise RuntimeError("commit interrupted")

    monkeypatch.setattr(SQLitePublicCorpusStore, "sync_catalog", fail_after_insert)
    with pytest.raises(RuntimeError):
        service.load(pid, "atomic")
    with db.connect() as c:
        assert c.execute("SELECT count(*) FROM episodes").fetchone()[0] == 20
        assert c.execute("SELECT count(*) FROM podcast_catalog_history_requests").fetchone()[0] == 0
    assert store.state(pid)["pending_json"] == "[]"


def test_repeated_titles_and_same_date_are_not_dropped(setup):
    _, _, episodes, feed, _, _, _ = setup
    known = [episodes[0]]
    siblings = [
        e.model_copy(update={"title": known[0].title, "published_at": known[0].published_at})
        for e in episodes[1:4]
    ]
    result = CatalogHistorySources.older(feed.model_copy(update={"episodes": siblings}), known)
    assert len(result) == 3


def test_youtube_sparse_discovery_seeds_do_not_hide_newer_missing_videos(setup):
    _, _, episodes, feed, _, _, _ = setup
    podcast = feed.podcast.model_copy(update={"feed_url": "https://www.youtube.com/channel/UCtest"})
    sources = CatalogHistorySources(
        youtube=lambda *args: feed.model_copy(update={"episodes": episodes[:21]})
    )
    selected, _, _, offset, terminal, _ = sources.fetch(podcast, [episodes[1], episodes[19]], {})
    assert episodes[0] in selected and episodes[2] in selected
    assert len(selected) == 18 and offset == 20 and terminal == "more"


def test_expired_cache_can_recheck_source(setup):
    db, pid, _, _, rss, _, service = setup
    service.load(pid, "first")
    with db.transaction() as c:
        c.execute(
            "UPDATE podcast_catalog_history SET checked_at='2000-01-01T00:00:00+00:00' "
            "WHERE podcast_id=?",
            (pid,),
        )
    assert service.status(pid)["status"] == "unknown"
    assert service.load(pid, "expired")["added"] == 20
    assert rss.call_count == 2


def test_youtube_history_repairs_channel_metadata_even_without_new_rows(setup):
    db, pid, episodes, feed, _, store, _ = setup
    channel = "https://www.youtube.com/channel/UCSHZKyawb77ixDdsGog4iWA"
    with db.transaction() as c:
        c.execute(
            "UPDATE podcasts SET feed_url=?,author=NULL,image_url=NULL WHERE id=?", (channel, pid)
        )
    metadata = feed.podcast.model_copy(
        update={
            "feed_url": channel,
            "title": "Lex Fridman",
            "author": "Lex Fridman",
            "image_url": "https://yt3.googleusercontent.com/avatar.jpg",
            "description": "Channel notes",
        }
    )
    source = Mock(
        return_value=feed.model_copy(
            update={"podcast": metadata, "episodes": episodes[:10], "available_count": 10}
        )
    )
    service = CatalogHistoryService(store, CatalogHistorySources(youtube=source))
    assert service.load(pid, "repair")["added"] == 0
    repaired, _ = store.context(pid)
    assert (repaired.title, repaired.author, repaired.image_url, repaired.description) == (
        "Lex Fridman",
        "Lex Fridman",
        metadata.image_url,
        "Channel notes",
    )
    assert repaired.feed_url == channel
    assert service.load(pid, "repair")["added"] == 0
    assert source.call_count == 1


def test_legacy_youtube_selection_cache_is_reset_once_without_changing_catalog(setup):
    db, pid, _, _, _, store, service = setup
    service.load(pid, "old-page")
    with db.transaction() as con:
        before = [dict(row) for row in con.execute("SELECT * FROM episodes ORDER BY id")]
        con.execute(
            "UPDATE podcast_catalog_history SET source_kind='youtube',status='exhausted',"
            "source_offset=900 WHERE podcast_id=?",
            (pid,),
        )
        con.execute(
            "DELETE FROM schema_migrations WHERE version='047_youtube_history_selection.sql'"
        )
    assert db.migrate() == ["047_youtube_history_selection.sql"]
    assert store.state(pid)["source_offset"] == 0
    assert service.status(pid) == {"status": "unknown", "has_more": True}
    assert db.migrate() == []
    with db.connect() as con:
        assert [dict(row) for row in con.execute("SELECT * FROM episodes ORDER BY id")] == before


def test_unavailable_candidate_uses_verified_provider_host(setup):
    import httpx

    _, _, episodes, feed, _, _, _ = setup
    podcast = feed.podcast.model_copy(
        update={"feed_url": "https://www.xiaoyuzhoufm.com/podcast/abc"}
    )
    old = "https://s1.proxy.wavpub.com/show.xml"
    current = "https://proxy.wavpub.com/show.xml"
    directory = Mock()
    directory.search_podcasts.return_value = [SimpleNamespace(feed_url=old, title=podcast.title)]
    rss = Mock(side_effect=[httpx.ConnectError("CERTIFICATE_VERIFY_FAILED"), feed])
    sources = CatalogHistorySources(
        rss=rss, xiaoyuzhou=Mock(return_value=feed), directory=directory
    )
    selected, url, kind, _, _, _ = sources.fetch(podcast, episodes[:20], {})
    assert len(selected) == 45 and url == current and kind == "verified_rss"
    assert [c.args[0] for c in rss.call_args_list] == [old, current]
    # A mirror's availability alone never establishes podcast identity.
    rss.side_effect = [
        httpx.ConnectError("CERTIFICATE_VERIFY_FAILED"),
        feed.model_copy(
            update={"podcast": feed.podcast.model_copy(update={"title": "Wrong show"})}
        ),
    ]
    with pytest.raises(RuntimeError, match="No verified history source"):
        sources.fetch(podcast, episodes[:20], {})


def test_tls_failure_is_not_retried_as_transient():
    import httpx

    from podcast_news_lab.feeds.rss import _transient_fetch_error

    assert not _transient_fetch_error(
        httpx.ConnectError("[SSL: CERTIFICATE_VERIFY_FAILED] certificate has expired")
    )
    assert _transient_fetch_error(httpx.ConnectError("Connection reset"))
