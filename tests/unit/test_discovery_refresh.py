from datetime import UTC, datetime

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.refresh_service import DiscoveryRefreshService
from podcast_news_lab.discovery.refresh_store import DiscoveryRefreshStore


def make_store(tmp_path):
    store = DiscoveryRefreshStore(Database(tmp_path / "db.sqlite3"), tmp_path)
    store.sources = lambda: [
        {"provider": "apple", "scope": scope, "expires_at": None} for scope in ("cn", "us")
    ]
    return store


def test_failure_isolated_and_backoff_survives_new_worker(tmp_path):
    store = make_store(tmp_path)
    calls = []
    now = [1000]

    def refresh(source):
        calls.append(source["scope"])
        if source["scope"] == "cn":
            raise RuntimeError("private url should never enter state")

    service = DiscoveryRefreshService(store, refresh, lambda: now[0])
    assert [r["status"] for r in service.tick()] == ["failed", "succeeded"]
    assert "private" not in store.path.read_text()
    assert all(r["status"] == "not_due" for r in service.tick())
    now[0] += 900
    service = DiscoveryRefreshService(store, refresh, lambda: now[0])
    assert [r["status"] for r in service.tick()] == ["failed", "not_due"]
    assert calls == ["cn", "us", "cn"]
    assert store.load()["apple:cn"]["next_attempt"] == 3700


def test_lock_blocks_duplicate_tick_and_releases_on_exception(tmp_path):
    store = make_store(tmp_path)
    service = DiscoveryRefreshService(store, lambda _: None)
    with store.lock() as acquired:
        assert acquired
        assert service.tick() == [{"status": "already_running"}]
    assert all(r["status"] == "succeeded" for r in service.tick())


def test_fresh_snapshot_never_requests_network_and_interrupted_attempt_recovers(tmp_path):
    store = make_store(tmp_path)
    store.sources = lambda: [
        {
            "provider": "apple",
            "scope": "cn",
            "expires_at": datetime.fromtimestamp(2000, UTC).isoformat(),
        }
    ]
    calls = []
    now = [1000]
    service = DiscoveryRefreshService(store, calls.append, lambda: now[0])
    assert service.tick()[0]["status"] == "not_due"
    assert calls == []
    with store.lock():
        store.save({"apple:cn": {"status": "running", "next_attempt": 2100}})
    now[0] = 2050
    assert service.tick()[0]["status"] == "not_due"
    assert store.load()["apple:cn"]["error_type"] == "Interrupted"
    now[0] = 2100
    assert service.tick()[0]["status"] == "not_due", "the killed attempt backs off from now"
    now[0] = 2050 + 900
    assert service.tick()[0]["status"] == "succeeded"
    assert len(calls) == 1


def test_a_source_killed_mid_run_backs_off_and_no_longer_starves_the_rest(tmp_path):
    # Production 2026-10-28: one hk feed never answered, the unit killed every run at its
    # 30-minute limit, and hk was due first again on each tick, so nothing after it ran.
    store = make_store(tmp_path)
    calls = []
    now = [10_000]
    service = DiscoveryRefreshService(
        store, lambda source: calls.append(source["scope"]), lambda: now[0]
    )
    for killed, backoff in ((1, 900), (2, 1800), (3, 3600)):
        with store.lock():
            store.save(
                {
                    **store.load(),
                    "apple:cn": {
                        "status": "running",
                        "failures": killed - 1,
                        "next_attempt": now[0] - 1,
                    },
                }
            )
        results = {r["source"]: r["status"] for r in service.tick()}
        assert results["apple:cn"] == "not_due"
        assert store.load()["apple:cn"]["next_attempt"] == now[0] + backoff
        now[0] += 21_600
    assert calls == ["us", "us", "us"], "the other source still refreshes on every tick"


def test_sources_only_use_successful_configured_snapshots(tmp_path):
    database = Database(tmp_path / "db.sqlite3")
    database.migrate()
    with database.connect() as connection:
        connection.execute("""INSERT INTO discovery_episode_snapshots
            (provider,scope,kind,source_url,query_json,status,fetched_at,item_count,failure_count)
            VALUES ('youtube-yt-dlp-search','global','POPULAR_EPISODES','fixture',
            '["podcast"]','SUCCEEDED','2026-09-01',1,0)""")
    sources = DiscoveryRefreshStore(database, tmp_path).sources()
    assert len(sources) == 1
    assert sources[0]["provider"] == "youtube"
    assert sources[0]["queries"] == ["podcast"]


def test_editorial_daily_interval_and_audit_are_independent(tmp_path):
    store = make_store(tmp_path)
    store.sources = lambda: [{"provider": "editorial", "scope": "local", "interval_seconds": 86400}]
    now = [1000]
    service = DiscoveryRefreshService(
        store, lambda _: [{"status": "ready", "episode_ids": [1]}], lambda: now[0]
    )
    assert service.tick()[0]["next_attempt"] == 87400
    assert store.load()["editorial:local"]["outcome"][0]["episode_ids"] == [1]
    now[0] += 21600
    assert service.tick()[0]["status"] == "not_due"
    now[0] = 87400
    assert service.tick()[0]["status"] == "succeeded"


def test_changed_editorial_brief_runs_once_and_failed_revision_keeps_backoff(tmp_path):
    store = make_store(tmp_path)
    revision = ["v1"]
    store.sources = lambda: [
        {
            "provider": "editorial",
            "scope": "local",
            "interval_seconds": 86400,
            "revision": revision[0],
        }
    ]
    now = [1000]
    calls = []

    def refresh(source):
        calls.append(source["revision"])
        if source["revision"] == "bad":
            raise ValueError("invalid brief")

    service = DiscoveryRefreshService(store, refresh, lambda: now[0])
    assert service.tick()[0]["status"] == "succeeded"
    assert service.tick()[0]["status"] == "not_due"
    revision[0] = "v2"
    assert service.tick()[0]["status"] == "succeeded"
    revision[0] = "bad"
    assert service.tick()[0]["status"] == "failed"
    assert service.tick()[0]["status"] == "not_due"
    assert calls == ["v1", "v2", "bad"]
