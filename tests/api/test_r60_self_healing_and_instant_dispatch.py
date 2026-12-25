"""Behavior tests for r60 safe ASR job IDs, instant RUNNING dispatch, and 3-tier feed healing."""

from __future__ import annotations

import hashlib
import re
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from podcast_news_lab.accounts.visibility import grant_private
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRJobIdentity,
    ASRRequestOutcome,
)
from podcast_news_lab.asr.episode_processing import ASREpisodeProcessingService
from podcast_news_lab.asr.run_store import ASRRunStore
from podcast_news_lab.db import Database
from podcast_news_lab.download.manager import DownloadManager, DownloadResult
from podcast_news_lab.feeds.apple import AppleResolution
from podcast_news_lab.feeds.rss import FeedUnavailableError, parse_rss_bytes
from podcast_news_lab.jobs.manager import JobManager
from podcast_news_lab.library.apple_catalog_service import (
    AppleCatalogService,
    AppleCatalogUnavailable,
)
from podcast_news_lab.library.catalog_feed_healer import (
    CatalogFeedHealer,
    CatalogFeedHealError,
    _fetch_public_rss_safely,
)
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from tests.test_asr_episode_processing_api import (
    FakeEpisodeAdapter,
    episode_client,
    process_payload,
)


def test_asr_job_id_is_url_safe_and_free_slot_projects_preparing_downloading_running(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    in_download = threading.Event()
    finish_download = threading.Event()
    first_done = threading.Event()

    with ThreadPoolExecutor(max_workers=2) as pool:
        def async_submit(task):
            def wrapped():
                try:
                    task()
                finally:
                    first_done.set()

            return pool.submit(wrapped)

        client, database_path, episode_id, profile_id = episode_client(
            tmp_path,
            adapter,
            asr_episode_submit=async_submit,
        )
        source_wav = tmp_path / "data/audio/episode.wav"
        wav_bytes = source_wav.read_bytes()
        expected_sha = hashlib.sha256(wav_bytes).hexdigest()
        source_wav.unlink()
        with sqlite3.connect(database_path) as connection:
            connection.execute(
                "DELETE FROM artifacts WHERE episode_id=? AND kind='audio'",
                (episode_id,),
            )
            podcast_id = connection.execute(
                "SELECT podcast_id FROM episodes WHERE id=?", (episode_id,)
            ).fetchone()[0]
            second_episode_id = int(
                connection.execute(
                    """
                    INSERT INTO episodes(
                        podcast_id, guid, episode_key, title, published_at, description,
                        enclosure_url, enclosure_type, rss_item_hash, created_at, updated_at
                    ) VALUES (
                        ?, 'ep-second-guid', 'ep-second-key', '第二集并发排队测试',
                        CURRENT_TIMESTAMP, '排队测试', 'https://example.test/ep2.wav',
                        'audio/wav', 'ep-second-hash', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                    )
                    RETURNING id
                    """,
                    (podcast_id,),
                ).fetchone()[0]
            )

        def staged_download(manager: DownloadManager, row) -> DownloadResult:
            ep_id = int(row["id"])
            partial = manager.audio_dir / f"partial-{ep_id}.wav"
            manager.database.upsert_artifact(
                ep_id, "audio", partial, "in_progress", model_or_tool_version="test-dl"
            )
            in_download.set()
            assert finish_download.wait(timeout=5.0)
            target = manager.audio_dir / f"ready-{ep_id}.wav"
            target.write_bytes(wav_bytes)
            manager.database.upsert_artifact(
                ep_id,
                "audio",
                target,
                "succeeded",
                sha256=expected_sha,
                size_bytes=len(wav_bytes),
                model_or_tool_version="test-dl",
            )
            return DownloadResult(ep_id, target, len(wav_bytes), expected_sha, 1.2, False)

        monkeypatch.setattr(DownloadManager, "download_one", staged_download)

        first = client.post(
            f"/api/episodes/{episode_id}/process",
            json=process_payload(profile_id, "r60-instant-running-01"),
        )
        assert first.status_code == 200
        first_body = first.json()
        job_id = first_body["job_id"]
        assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}", job_id), job_id
        assert job_id.startswith("asr_")
        assert first_body["status"] == "RUNNING"
        assert first_body["queued_behind_active"] is False
        assert first_body["stage"] == "preparing_audio"

        assert in_download.wait(timeout=3.0)
        polling = client.get(f"/api/jobs/{job_id}").json()
        assert polling["status"] == "RUNNING"
        assert polling["stage"] == "downloading_audio"
        assert polling["activity"] == "downloading_audio"

        # Submitting a second episode while the first is RUNNING marks queued_behind_active=True.
        second = client.post(
            f"/api/episodes/{second_episode_id}/process",
            json=process_payload(profile_id, "r60-queued-second-02"),
        )
        assert second.status_code == 200
        assert second.json()["queued_behind_active"] is True

        finish_download.set()
        assert first_done.wait(timeout=5.0)


def test_html_block_page_heals_via_xiaoyuzhou_without_duplicates_or_unique_collision(
    tmp_path: Path,
) -> None:
    database = Database(tmp_path / "heal-xyz.sqlite3")
    database.migrate()
    xyz_pid = "67891a429407dcd1bfbfcfcb"
    existing_eid = "6afdbe84fe62f8f52c4d42ea"
    xyz_canonical_url = f"https://www.xiaoyuzhoufm.com/podcast/{xyz_pid}"
    dead_bridge_url = "https://feed.xyzfm.space/wb39te6k9gqw"

    # Seed another podcast row already occupying the canonical Xiaoyuzhou URL (like podcast 150).
    database.upsert_podcast(
        PodcastRecord(
            title="资讯早7点",
            author="王子Wz",
            feed_url=xyz_canonical_url,
            resolved_at=datetime(2026, 11, 6, tzinfo=UTC),
        )
    )
    # Seed podcast 91 on the broken bridge with existing 1119 episode.
    broken_feed = FeedResult(
        podcast=PodcastRecord(
            title="资讯早7点",
            author="王子Wz",
            feed_url=dead_bridge_url,
            resolved_at=datetime(2026, 11, 19, tzinfo=UTC),
        ),
        episodes=[
            EpisodeRecord(
                guid=existing_eid,
                episode_key=existing_eid,
                title="1119 天翼云｜迪士尼日赚3.6亿仍要裁员",
                published_at=datetime(2026, 11, 18, 23, 0, tzinfo=UTC),
                description="旧列表摘要",
                duration_seconds=1096.0,
                enclosure_url=(
                    f"https://dts-api.xiaoyuzhoufm.com/track/{xyz_pid}/{existing_eid}/"
                    f"media.xyzcdn.net/{xyz_pid}/lnIJpkcCH6kl-W4gO2XliN0nM1XO.m4a"
                ),
                enclosure_type="audio/mp4",
                episode_url=f"https://www.xiaoyuzhoufm.com/episode/{existing_eid}?utm_source=rss",
                rss_item_hash="hash-1119",
            )
        ],
        requested_count=20,
        available_count=1,
    )
    service_seed = AppleCatalogService(database)
    sync_init = service_seed.public_store.sync_catalog(
        broken_feed, discovery_source="apple-top", processing_policy="metadata_only"
    )
    podcast_id = sync_init.podcast_id
    existing_ep_db_id = sync_init.episode_ids[0]

    qiniu_403_html = (
        b"<!doctype html>\n<html lang='zh-CN'><head><title>403</title></head>"
        b"<body>blocked</body></html>"
    )
    with pytest.raises(FeedUnavailableError):
        parse_rss_bytes(qiniu_403_html, dead_bridge_url, 20)

    def broken_rss_fetcher(url: str, **_kwargs) -> FeedResult:
        return parse_rss_bytes(qiniu_403_html, url, 20)

    def fake_xiaoyuzhou_fetcher(url: str, *, limit: int = 20, **_kwargs) -> FeedResult:
        assert url == xyz_canonical_url
        return FeedResult(
            podcast=PodcastRecord(
                title="资讯早7点",
                author="王子Wz",
                feed_url=xyz_canonical_url,
                resolved_at=datetime(2026, 11, 23, tzinfo=UTC),
            ),
            episodes=[
                EpisodeRecord(
                    guid="xiaoyuzhou:6af528bc3caef3b52f547d83",
                    episode_key="xiaoyuzhou:6af528bc3caef3b52f547d83",
                    title="1123 阿联酋航空Emirates｜郎平获排球勋章",
                    published_at=datetime(2026, 11, 22, 23, 0, tzinfo=UTC),
                    description="<p>1123 完整富文本节目单</p>",
                    duration_seconds=910.0,
                    enclosure_url=f"https://media.xyzcdn.net/{xyz_pid}/lu-ByG9-gdpVBg32h8K9tQzr3AzR.m4a",
                    enclosure_type="audio/mp4",
                    episode_url="https://www.xiaoyuzhoufm.com/episode/6af528bc3caef3b52f547d83",
                    rss_item_hash="hash-1123",
                ),
                EpisodeRecord(
                    guid=f"xiaoyuzhou:{existing_eid}",
                    episode_key=f"xiaoyuzhou:{existing_eid}",
                    title="1119 天翼云｜迪士尼日赚3.6亿仍要裁员",
                    published_at=datetime(2026, 11, 18, 23, 0, tzinfo=UTC),
                    description="<p>1119 富文本更新</p>",
                    duration_seconds=1096.0,
                    enclosure_url=f"https://media.xyzcdn.net/{xyz_pid}/lnIJpkcCH6kl-W4gO2XliN0nM1XO.m4a",
                    enclosure_type="audio/mp4",
                    episode_url=f"https://www.xiaoyuzhoufm.com/episode/{existing_eid}",
                    rss_item_hash="hash-1119-v2",
                ),
            ][:limit],
            requested_count=limit,
            available_count=2,
        )

    healer = CatalogFeedHealer(
        database,
        rss_fetcher=broken_rss_fetcher,
        xiaoyuzhou_fetcher=fake_xiaoyuzhou_fetcher,
    )
    service = AppleCatalogService(
        database,
        feed_fetcher=broken_rss_fetcher,
        feed_healer=healer,
    )
    service.refresh_existing(podcast_id, limit=20)

    with database.connect() as connection:
        rows = connection.execute(
            "SELECT id, episode_key, title FROM episodes "
            "WHERE podcast_id=? ORDER BY published_at DESC",
            (podcast_id,),
        ).fetchall()
    assert len(rows) == 2
    assert rows[0]["title"].startswith("1123 ")
    assert int(rows[1]["id"]) == existing_ep_db_id
    assert rows[1]["episode_key"] == existing_eid


def test_broken_rss_heals_via_apple_episode_directory_and_dirty_xml_sanitizes(
    tmp_path: Path,
) -> None:
    dirty_xml = (
        b"\xef\xbb\xbf  \n<?xml version='1.0' encoding='utf-8'?>\n"
        b"<rss version='2.0'><channel><title>Tech & Science\x0c Daily</title>"
        b"<item><title>Ep 1: R&D & Growth</title><guid>ep-1</guid>"
        b"<pubDate>Sun, 22 Nov 2026 08:00:00 GMT</pubDate>"
        b"<enclosure url='https://example.com/ep1.mp3' type='audio/mpeg'/>"
        b"</item></channel></rss>"
    )
    repaired = parse_rss_bytes(dirty_xml, "https://example.com/dirty.xml", 5)
    assert repaired.podcast.title == "Tech & Science Daily"
    assert repaired.episodes[0].title == "Ep 1: R&D & Growth"

    database = Database(tmp_path / "heal-apple.sqlite3")
    database.migrate()
    init_feed = FeedResult(
        podcast=PodcastRecord(
            apple_collection_id="1794422481",
            title="早间商业播客",
            author="主播甲",
            feed_url="https://dead-origin.example/rss.xml",
            resolved_at=datetime(2026, 11, 18, tzinfo=UTC),
        ),
        episodes=[
            EpisodeRecord(
                guid="old-ep-1",
                episode_key="old-ep-1",
                title="旧节目 01",
                published_at=datetime(2026, 11, 18, tzinfo=UTC),
                description="旧说明",
                enclosure_url="https://cdn.example/old-01.m4a",
                rss_item_hash="old-hash",
            )
        ],
        requested_count=10,
        available_count=1,
    )
    base = AppleCatalogService(database)
    podcast_id = base.public_store.sync_catalog(
        init_feed, discovery_source="apple-top", processing_policy="metadata_only"
    ).podcast_id

    def dead_rss(*_args, **_kwargs) -> FeedResult:
        raise FeedUnavailableError("播客源站暂时无法访问")

    def same_dead_apple(cid: str, _timeout: float) -> AppleResolution:
        return AppleResolution(
            collection_id=cid,
            feed_url="https://dead-origin.example/rss.xml",
            title="早间商业播客",
            author="主播甲",
            resolved_at=datetime(2026, 11, 23, tzinfo=UTC),
            raw_json="{}",
        )

    def fake_http_get(url: str, *, params: dict | None = None, **_kwargs) -> httpx.Response:
        assert "lookup" in url and params and params.get("entity") == "podcastEpisode"
        payload = {
            "resultCount": 2,
            "results": [
                {
                    "wrapperType": "track",
                    "kind": "podcast",
                    "collectionId": 1794422481,
                    "collectionName": "早间商业播客",
                    "artistName": "主播甲",
                },
                {
                    "wrapperType": "podcastEpisode",
                    "trackId": 1000999888,
                    "trackName": "1123 Apple 目录兜底新节目",
                    "releaseDate": "2026-11-22T23:00:00Z",
                    "description": "来自 Apple 目录兜底的节目说明",
                    "episodeUrl": "https://cdn.example/new-1123.m4a",
                    "episodeFileExtension": "m4a",
                    "trackTimeMillis": 920000,
                },
            ],
        }
        return httpx.Response(200, json=payload, request=httpx.Request("GET", url))

    healer = CatalogFeedHealer(
        database,
        rss_fetcher=dead_rss,
        apple_resolver=same_dead_apple,
        http_get=fake_http_get,
    )
    service = AppleCatalogService(database, feed_fetcher=dead_rss, feed_healer=healer)
    service.refresh_existing(podcast_id, limit=10)

    with database.connect() as connection:
        titles = [
            r["title"]
            for r in connection.execute(
                "SELECT title FROM episodes WHERE podcast_id=? ORDER BY published_at DESC",
                (podcast_id,),
            ).fetchall()
        ]
    assert titles == ["1123 Apple 目录兜底新节目", "旧节目 01"]

    # When every channel fails, error message is localized Chinese without raw XML syntax noise.
    failing_healer = CatalogFeedHealer(
        database,
        rss_fetcher=dead_rss,
        apple_resolver=same_dead_apple,
        http_get=lambda url, **_k: httpx.Response(
            503, json={"results": []}, request=httpx.Request("GET", url)
        ),
    )
    failing_service = AppleCatalogService(
        database, feed_fetcher=dead_rss, feed_healer=failing_healer
    )
    with pytest.raises(AppleCatalogUnavailable) as exc_info:
        failing_service.refresh_existing(podcast_id, limit=10)
    msg = str(exc_info.value)
    assert "已有内容不受影响" in msg
    assert "<unknown>" not in msg
    assert "post-processing failed" not in msg


def test_started_event_waits_outside_start_lock_and_lifecycle_lock(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. JobManager.launch must release _lifecycle_lock before started_event.wait(0.05).
    database = Database(tmp_path / "locks.sqlite3")
    database.migrate()
    manager = JobManager(database, tmp_path / "data", project_root=tmp_path)
    lifecycle_locked_during_wait: list[bool] = []
    release_job = threading.Event()
    orig_wait = threading.Event.wait

    def probe_wait(self: threading.Event, timeout: float | None = None) -> bool:
        if timeout == 0.05:
            lifecycle_locked_during_wait.append(manager._lifecycle_lock.locked())
        return orig_wait(self, timeout=timeout)

    monkeypatch.setattr(threading.Event, "wait", probe_wait)
    try:
        # Hold _run before mark_running by patching store.mark_running briefly.
        orig_mark_running = manager.store.mark_running

        def slow_mark_running(job_id: str) -> None:
            release_job.wait(timeout=0.5)
            orig_mark_running(job_id)

        monkeypatch.setattr(manager.store, "mark_running", slow_mark_running)
        job_id = manager.launch(
            kind="EPISODE_AI_PIPELINE",
            command=None,
            after_success=lambda: None,
        )
        assert job_id
        assert lifecycle_locked_during_wait == [False]
    finally:
        release_job.set()
        manager.close()

    # 2. ASREpisodeProcessingService.start must release _start_lock before started_event.wait(0.05).
    adapter = FakeEpisodeAdapter()
    start_locked_during_wait: list[bool] = []
    captured_services: list[ASREpisodeProcessingService] = []
    orig_asr_init = ASREpisodeProcessingService.__init__

    def capture_asr_init(self: ASREpisodeProcessingService, *args, **kwargs) -> None:
        orig_asr_init(self, *args, **kwargs)
        captured_services.append(self)

    monkeypatch.setattr(ASREpisodeProcessingService, "__init__", capture_asr_init)
    with ThreadPoolExecutor(max_workers=1) as pool:
        hold_worker = threading.Event()
        worker_done = threading.Event()

        def delayed_submit(task):
            def wrapped():
                try:
                    hold_worker.wait(timeout=0.5)
                    task()
                finally:
                    worker_done.set()

            return pool.submit(wrapped)

        client, _, ep_id, profile_id = episode_client(
            tmp_path / "asr-lock",
            adapter,
            asr_episode_submit=delayed_submit,
        )
        service = captured_services[-1]

        def probe_asr_wait(self: threading.Event, timeout: float | None = None) -> bool:
            if timeout == 0.05:
                start_locked_during_wait.append(service._start_lock.locked())
            return orig_wait(self, timeout=timeout)

        monkeypatch.setattr(threading.Event, "wait", probe_asr_wait)
        try:
            resp = client.post(
                f"/api/episodes/{ep_id}/process",
                json=process_payload(profile_id, "conf-lock-outside"),
            )
            assert resp.status_code == 200
            assert start_locked_during_wait == [False]
            first_job_id = resp.json()["job_id"]

            # Also verify _submit_episode_adapter created=False branch returns dict cleanly
            # without tuple-unpacking ValueError when get_by_confirmation races to miss.
            orig_get_by_conf = service.run_store.get_by_confirmation
            monkeypatch.setattr(service.run_store, "get_by_confirmation", lambda _cid: None)
            monkeypatch.setattr(service.run_store, "get_active_episode_run", lambda _eid: None)
            try:
                dedup_resp = client.post(
                    f"/api/episodes/{ep_id}/process",
                    json=process_payload(profile_id, "conf-lock-outside"),
                )
                assert dedup_resp.status_code == 200
                assert dedup_resp.json()["job_id"] == first_job_id
                assert dedup_resp.json()["deduplicated"] is True
            finally:
                monkeypatch.setattr(service.run_store, "get_by_confirmation", orig_get_by_conf)
        finally:
            hold_worker.set()
            worker_done.wait(timeout=5.0)


def test_run_store_provisional_retry_after_bind_prepared_audio_preserves_pk_and_audit(
    tmp_path: Path,
) -> None:
    database = Database(tmp_path / "run-store-pk.sqlite3")
    database.migrate()
    store = ASRRunStore(database)
    prov_identity = ASRJobIdentity(
        job_id="a" * 64,
        provider="assemblyai",
        model="universal-2",
        audio_sha256=hashlib.sha256(b"provisional:12314:url").hexdigest(),
        config_sha256="c" * 64,
    )
    real_identity = ASRJobIdentity(
        job_id="b" * 64,
        provider="assemblyai",
        model="universal-2",
        audio_sha256=hashlib.sha256(b"downloaded-real-audio-bytes").hexdigest(),
        config_sha256="c" * 64,
    )
    with database.connect() as conn:
        conn.execute(
            "INSERT INTO podcasts(id, title, feed_url, resolved_at) "
            "VALUES (1, 'P', 'https://example.com/p.xml', '2026-11-23T00:00:00Z')"
        )
        conn.execute(
            "INSERT INTO episodes(id, podcast_id, guid, episode_key, title, published_at, "
            "description, enclosure_url, rss_item_hash, created_at, updated_at) "
            "VALUES (12314, 1, 'g1', 'k1', 'Ep', '2026-11-23T00:00:00Z', '', "
            "'https://example.com/a.m4a', 'h1', '2026-11-23T00:00:00Z', '2026-11-23T00:00:00Z')"
        )
        conn.commit()

    run1, created1 = store.create_attempt(
        identity=prov_identity,
        confirmation_id="conf-prov-1",
        profile_id=None,
        credential_id=None,
        requested_language="zh",
        audio_duration_seconds=100.0,
        purpose="EPISODE_TRANSCRIPTION",
        episode_id=12314,
        initial_stage="PREPARING_AUDIO",
    )
    assert created1 is True
    job_id_1 = str(run1["processing_job_id"])
    assert job_id_1.startswith("asr_") and ":" not in job_id_1

    store.mark_running(str(run1["id"]))
    store.bind_prepared_audio(
        str(run1["id"]),
        identity=real_identity,
        audio_duration_seconds=105.0,
    )
    store.complete_failure(
        str(run1["id"]),
        request_outcome=ASRRequestOutcome.REJECTED.value,
        error_category=ASRErrorCategory.UNKNOWN.value,
        safe_to_failover=True,
        latency_ms=250,
        error_message="temporary upstream 503",
        network_request_performed=True,
        audio_uploaded=False,
    )

    # Retry with provisional identity again (hosted mode cleaned temporary audio):
    run2, created2 = store.create_attempt(
        identity=prov_identity,
        confirmation_id="conf-prov-2",
        profile_id=None,
        credential_id=None,
        requested_language="zh",
        audio_duration_seconds=100.0,
        purpose="EPISODE_TRANSCRIPTION",
        episode_id=12314,
        initial_stage="PREPARING_AUDIO",
    )
    assert created2 is True
    assert str(run2["processing_job_id"]) == job_id_1
    assert int(run2["attempt"]) == 2

    with database.connect() as conn:
        runs = conn.execute(
            "SELECT attempt, status FROM asr_runs WHERE processing_job_id=? ORDER BY attempt",
            (job_id_1,),
        ).fetchall()
    assert [(int(r["attempt"]), str(r["status"])) for r in runs] == [
        (1, "FAILED"),
        (2, "PENDING"),
    ]


def test_catalog_healer_blocks_ssrf_redirects_and_isolates_private_podcasts(
    tmp_path: Path,
) -> None:
    database = Database(tmp_path / "ssrf-private.sqlite3")
    database.migrate()

    # 1. Seed a private podcast (not in public corpus + has episode_private_access).
    private_url = "https://secret.example/private-token-feed.xml"
    with database.transaction() as conn:
        conn.execute(
            "INSERT INTO podcasts(id, title, author, feed_url, resolved_at) "
            "VALUES (77, '私密内部纪要', '内部团队', ?, '2026-11-23T00:00:00Z')",
            (private_url,),
        )
        conn.execute(
            "INSERT INTO episodes(id, podcast_id, guid, episode_key, title, published_at, "
            "description, enclosure_url, rss_item_hash, created_at, updated_at) "
            "VALUES (701, 77, 'priv-1', 'priv-1', '内部复盘', '2026-11-23T00:00:00Z', '', "
            "'https://media.xyzcdn.net/67891a429407dcd1bfbfcfcb/priv.m4a', 'hp', "
            "'2026-11-23T00:00:00Z', '2026-11-23T00:00:00Z')"
        )
        grant_private(conn, 701, 1, "2026-11-23T00:00:00Z")

    outbound_calls: list[str] = []
    private_healer = CatalogFeedHealer(
        database,
        xiaoyuzhou_fetcher=lambda url, **_k: outbound_calls.append(url) or pytest.fail("leaked"),
        apple_resolver=lambda cid, _t: outbound_calls.append(cid) or pytest.fail("leaked"),
        http_get=lambda url, **_k: outbound_calls.append(url) or pytest.fail("leaked"),
    )
    with pytest.raises(CatalogFeedHealError, match="私有或未公开"):
        private_healer.heal(podcast_id=77, limit=10)
    assert outbound_calls == []
    with database.connect() as conn:
        assert (
            conn.execute("SELECT feed_url FROM podcasts WHERE id=77").fetchone()["feed_url"]
            == private_url
        )

    # 2. Seed a public podcast and verify SSRF targets (169.254.0.23 / 127.0.0.1 / DNS private)
    # are rejected in both Tier 2 (migrated feedUrl) and Tier 3 (episodeUrl).
    public_service = AppleCatalogService(database)
    pub_sync = public_service.public_store.sync_catalog(
        FeedResult(
            podcast=PodcastRecord(
                apple_collection_id="99887766",
                title="公开测试播客",
                author="测试主播",
                feed_url="https://dead-public.example/rss.xml",
                resolved_at=datetime(2026, 11, 20, tzinfo=UTC),
            ),
            episodes=[
                EpisodeRecord(
                    guid="pub-1",
                    episode_key="pub-1",
                    title="公开第一期",
                    published_at=datetime(2026, 11, 20, tzinfo=UTC),
                    description="desc",
                    enclosure_url="https://cdn.example/pub-1.mp3",
                    rss_item_hash="hpub1",
                )
            ],
            requested_count=10,
            available_count=1,
        ),
        discovery_source="apple-top",
        processing_policy="metadata_only",
    )
    # Attach a private episode under the same public podcast_id carrying a secret Xiaoyuzhou pid:
    # the public podcast MUST still self-heal, while existing_rows MUST NOT read the private URL.
    with database.transaction() as conn:
        conn.execute(
            "INSERT INTO episodes(id, podcast_id, guid, episode_key, title, published_at, "
            "description, enclosure_url, rss_item_hash, created_at, updated_at) "
            "VALUES (799, ?, 'priv-under-pub', 'priv-under-pub', '个人私下导入单集', "
            "'2026-11-21T00:00:00Z', '', "
            "'https://media.xyzcdn.net/abcdef0123456789abcdef01/secret.m4a', 'hpriv', "
            "'2026-11-21T00:00:00Z', '2026-11-21T00:00:00Z')",
            (pub_sync.podcast_id,),
        )
        grant_private(conn, 799, 1, "2026-11-21T00:00:00Z")

    rss_fetched_urls: list[str] = []
    xyz_leaked_urls: list[str] = []

    def ssrf_apple_resolver(cid: str, _timeout: float) -> AppleResolution:
        return AppleResolution(
            collection_id=cid,
            feed_url="http://169.254.0.23/latest/meta-data/iam",
            title="公开测试播客",
            author="测试主播",
            resolved_at=datetime(2026, 11, 23, tzinfo=UTC),
            raw_json="{}",
        )

    def ssrf_apple_episodes_http_get(url: str, **_kwargs) -> httpx.Response:
        payload = {
            "resultCount": 4,
            "results": [
                {
                    "wrapperType": "track",
                    "collectionId": 99887766,
                    "collectionName": "公开测试播客",
                },
                {
                    "wrapperType": "podcastEpisode",
                    "trackId": 1001,
                    "trackName": "内网回环恶意单集",
                    "releaseDate": "2026-11-23T01:00:00Z",
                    "episodeUrl": "http://127.0.0.1:8877/api/health",
                },
                {
                    "wrapperType": "podcastEpisode",
                    "trackId": 1002,
                    "trackName": "DNS 重绑定恶意单集",
                    "releaseDate": "2026-11-23T02:00:00Z",
                    "episodeUrl": "https://rebind-internal.example/ep.mp3",
                },
                {
                    "wrapperType": "podcastEpisode",
                    "trackId": 1003,
                    "trackName": "合法公网新单集",
                    "releaseDate": "2026-11-23T03:00:00Z",
                    "episodeUrl": "https://cdn-public.example/ep-1003.m4a",
                    "episodeFileExtension": "m4a",
                },
            ],
        }
        return httpx.Response(200, json=payload, request=httpx.Request("GET", url))

    def strict_url_validator(candidate_url: str) -> None:
        if "rebind-internal.example" in candidate_url:
            raise ValueError("DNS resolved to private address")

    ssrf_healer = CatalogFeedHealer(
        database,
        rss_fetcher=lambda u, **_k: rss_fetched_urls.append(u) or pytest.fail("SSRF reached"),
        xiaoyuzhou_fetcher=lambda u, **_k: xyz_leaked_urls.append(u) or pytest.fail("priv leaked"),
        apple_resolver=ssrf_apple_resolver,
        http_get=ssrf_apple_episodes_http_get,
        url_validator=strict_url_validator,
    )
    healed = ssrf_healer.heal(podcast_id=pub_sync.podcast_id, limit=10)
    assert rss_fetched_urls == []
    assert xyz_leaked_urls == []
    assert healed.strategy == "apple_episode_directory"
    assert [ep.title for ep in healed.feed.episodes] == ["合法公网新单集"]

    # 3. Verify hop-by-hop redirect SSRF check in _fetch_public_rss_safely blocks 302 -> internal IP
    # before sending a request to the redirect target.
    requested_hops: list[str] = []
    orig_client = httpx.Client

    def mock_redirect_client(**kwargs):
        def handler(req: httpx.Request) -> httpx.Response:
            requested_hops.append(str(req.url))
            return httpx.Response(
                302,
                headers={"Location": "http://169.254.0.23/latest/meta-data"},
                request=req,
            )

        return orig_client(transport=httpx.MockTransport(handler), **kwargs)

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(httpx, "Client", mock_redirect_client)
        with pytest.raises(ValueError, match="non-global IP|public"):
            _fetch_public_rss_safely(
                "https://migrated-public.example/rss.xml",
                requested_count=5,
                apple=None,
                timeout_seconds=5.0,
                url_validator=lambda _u: None,
            )
    assert requested_hops == ["https://migrated-public.example/rss.xml"]
