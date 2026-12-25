from datetime import UTC, datetime

from podcast_news_lab.db import Database
from podcast_news_lab.feeds.youtube_description_refresh import (
    YouTubeDescriptionRefresh,
    extract_watch_description,
)
from podcast_news_lab.feeds.youtube_description_store import YouTubeDescriptionStore
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def setup(tmp_path, descriptions=("",)):
    db = Database(tmp_path / "db.sqlite3")
    db.migrate()
    podcast = db.upsert_podcast(
        PodcastRecord(
            title="YT", feed_url="https://youtube.com/@test", resolved_at=datetime.now(UTC)
        )
    )
    ids = db.upsert_episodes(
        podcast,
        [
            EpisodeRecord(
                episode_key=f"youtube:video{i:06d}",
                title="Video",
                published_at=datetime.now(UTC),
                description=description,
                enclosure_type="video/youtube",
                enclosure_url=f"https://www.youtube.com/watch?v=video{i:06d}",
                episode_url=f"https://www.youtube.com/watch?v=video{i:06d}",
                rss_item_hash="test",
            )
            for i, description in enumerate(descriptions)
        ],
    )
    return db, YouTubeDescriptionStore(db), ids


def state(db, id):
    with db.connect() as c:
        return c.execute(
            "SELECT * FROM youtube_description_refresh WHERE episode_id=?", (id,)
        ).fetchone()


def description(db, id):
    return db.episode_rows([id])[0]["description"]


def test_backfill_shorter_refresh_and_audit_without_user_side_effects(tmp_path):
    db, store, ids = setup(tmp_path)
    now = [1000.0]
    text = ["full\n00:10 chapter"]
    service = YouTubeDescriptionRefresh(store, lambda _: text[0], clock=lambda: now[0])
    assert service.tick()[0]["status"] == "updated"
    assert description(db, ids[0]) == text[0]
    assert service.tick() == []
    now[0] += 604800
    text[0] = "shortened by author"
    assert service.tick()[0]["status"] == "updated"
    with db.connect() as c:
        rows = c.execute(
            "SELECT old_description FROM youtube_description_revisions ORDER BY id"
        ).fetchall()
        assert [r[0] for r in rows] == ["", "full\n00:10 chapter"]
        assert c.execute("SELECT COUNT(*) FROM episode_import_metadata").fetchone()[0] == 0
        assert c.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0


def test_failure_isolated_bounded_and_backoff_survives_restart(tmp_path):
    db, store, ids = setup(tmp_path, ("", "", ""))

    def extract(video):
        if video == "video000000":
            raise RuntimeError("secret should not be logged")
        return "complete"

    service = YouTubeDescriptionRefresh(store, extract, clock=lambda: 1000.0)
    assert [r["status"] for r in service.tick(limit=2)] == ["failed", "updated"]
    assert state(db, ids[0])["next_attempt"] == 1900
    assert state(db, ids[0])["error_type"] == "RuntimeError"
    assert len(service.tick()) == 1
    assert service.tick() == []
    service = YouTubeDescriptionRefresh(store, extract, clock=lambda: 1900.0)
    assert service.tick()[0]["status"] == "failed"
    assert state(db, ids[0])["next_attempt"] == 3700


def test_empty_result_preserves_existing_and_rechecks_daily(tmp_path):
    db, store, ids = setup(tmp_path, ("complete", ""))
    service = YouTubeDescriptionRefresh(store, lambda _: "", clock=lambda: 1000.0)
    assert {r["status"] for r in service.tick()} == {"empty_source", "unchanged"}
    assert description(db, ids[0]) == "complete"
    assert all(state(db, id)["next_attempt"] == 87400 for id in ids)


def test_import_freshness_and_lease_prevent_late_worker_overwrite(tmp_path):
    db, store, ids = setup(tmp_path)

    def extract(_):
        with db.connect() as c:
            c.execute("UPDATE episodes SET description='new import' WHERE id=?", (ids[0],))
        store.imported(ids, 1001.0)
        return "stale worker"

    assert (
        YouTubeDescriptionRefresh(store, extract, clock=lambda: 1000.0).tick()[0]["status"]
        == "superseded"
    )
    assert description(db, ids[0]) == "new import"
    assert state(db, ids[0])["next_attempt"] == 605801
    assert store.candidates(1002, 10) == []


def test_concurrent_write_without_marker_is_preserved(tmp_path):
    db, store, ids = setup(tmp_path)

    def extract(_):
        with db.connect() as c:
            c.execute("UPDATE episodes SET description='other refresh' WHERE id=?", (ids[0],))
        return "outdated"

    assert (
        YouTubeDescriptionRefresh(store, extract, clock=lambda: 1000.0).tick()[0]["status"]
        == "superseded"
    )
    assert description(db, ids[0]) == "other refresh"


def test_claim_crash_expiry_invalid_identity_and_time_budget(tmp_path):
    db, store, ids = setup(tmp_path, ("", ""))
    assert store.claim(ids[0], 1000)
    assert not store.claim(ids[0], 1000)
    with db.connect() as c:
        c.execute(
            "UPDATE episodes SET episode_url='https://example.org/private' WHERE id=?", (ids[1],)
        )
    calls = []
    service = YouTubeDescriptionRefresh(
        store, lambda id: calls.append(id) or "ok", clock=lambda: 1001.0
    )
    assert service.tick()[0]["status"] == "failed"
    assert calls == []
    service = YouTubeDescriptionRefresh(store, lambda _: "ok", clock=lambda: 1900.0)
    assert service.tick()[0]["status"] == "updated"
    assert description(db, ids[0]) == "ok"
    assert service.tick(budget_seconds=0) == []


def test_watch_adapter_checks_identity_and_never_downloads(monkeypatch):
    import json
    from types import SimpleNamespace

    import pytest

    payload = {"id": "video000000", "description": "full"}

    def run(args, **kw):
        assert "--skip-download" in args and "--no-playlist" in args and "--ignore-config" in args
        assert kw["timeout"] == 60
        return SimpleNamespace(stdout=json.dumps(payload))

    monkeypatch.setattr("podcast_news_lab.feeds.youtube_description_refresh.subprocess.run", run)
    assert extract_watch_description("video000000") == "full"
    payload["id"] = "wrong"
    with pytest.raises(ValueError):
        extract_watch_description("video000000")


def test_new_import_records_freshness_without_second_fetch(tmp_path, monkeypatch):
    from podcast_news_lab.config import AppConfig, StorageConfig
    from podcast_news_lab.feeds.external import fetch_youtube
    from podcast_news_lab.pipelines import corpus

    db = Database(tmp_path / "import.sqlite3")
    db.migrate()
    config = AppConfig(storage=StorageConfig(root=tmp_path, database=db.path))
    feed = fetch_youtube(
        "https://www.youtube.com/watch?v=video000000",
        1,
        extractor=lambda *_: {
            "id": "video000000",
            "title": "Imported",
            "description": "complete\n00:10 start",
            "channel": "Channel",
            "channel_url": "https://youtube.com/@channel",
            "upload_date": "20260918",
        },
    )
    monkeypatch.setattr(corpus, "fetch_external_source", lambda *_, **__: feed)
    _, rows, _, _ = corpus.ingest_metadata(
        "https://www.youtube.com/watch?v=video000000", 1, config, db
    )
    id = rows[0]["id"]
    assert state(db, id)["status"] == "succeeded"
    calls = []
    assert YouTubeDescriptionRefresh(YouTubeDescriptionStore(db), calls.append).tick() == []
    assert calls == []
