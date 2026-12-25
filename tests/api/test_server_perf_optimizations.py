"""Behavior tests for async ASR prep, safe gzip, payload slimming, and hosted process state."""

from __future__ import annotations

import hashlib
import re
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from podcast_news_lab.db import Database
from podcast_news_lab.download.manager import DownloadManager, DownloadResult
from podcast_news_lab.feeds.apple import AppleResolution
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from tests.api.support import seeded_client
from tests.test_asr_episode_processing_api import (
    FakeEpisodeAdapter,
    episode_client,
    process_payload,
)


def test_episode_process_returns_pending_immediately_while_audio_downloads_in_background(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    download_started = threading.Event()
    allow_download_finish = threading.Event()
    worker_done = threading.Event()

    with ThreadPoolExecutor(max_workers=1) as pool:
        def async_submit(task):
            def wrapped():
                try:
                    task()
                finally:
                    worker_done.set()

            return pool.submit(wrapped)

        client, database_path, episode_id, profile_id = episode_client(
            tmp_path,
            adapter,
            asr_episode_submit=async_submit,
        )
        source_wav = tmp_path / "data/audio/episode.wav"
        wav_bytes = source_wav.read_bytes()
        expected_sha256 = hashlib.sha256(wav_bytes).hexdigest()
        source_wav.unlink()
        # Clear stored sha256 so start() uses provisional identity until download completes.
        with sqlite3.connect(database_path) as connection:
            connection.execute(
                "DELETE FROM artifacts WHERE episode_id=? AND kind='audio'",
                (episode_id,),
            )

        def gated_download(manager: DownloadManager, row) -> DownloadResult:
            download_started.set()
            assert allow_download_finish.wait(timeout=5.0), "POST must return early"
            target = manager.audio_dir / "downloaded-episode.wav"
            target.write_bytes(wav_bytes)
            manager.database.upsert_artifact(
                int(row["id"]),
                "audio",
                target,
                "succeeded",
                sha256=expected_sha256,
                size_bytes=len(wav_bytes),
                model_or_tool_version="test-download",
            )
            return DownloadResult(
                episode_id=int(row["id"]),
                path=target,
                size_bytes=len(wav_bytes),
                sha256=expected_sha256,
                duration_seconds=1.2,
                reused=False,
            )

        monkeypatch.setattr(DownloadManager, "download_one", gated_download)

        response = client.post(
            f"/api/episodes/{episode_id}/process",
            json=process_payload(profile_id, "async-audio-prep-01"),
        )
        assert response.status_code == 200
        body = response.json()
        assert body["status"] in {"PENDING", "RUNNING"}
        assert body["job_id"].startswith("asr_")
        assert ":" not in body["job_id"] and len(body["job_id"]) <= 64
        assert adapter.calls == 0

        in_flight = client.get(f"/api/episodes/{episode_id}/processing")
        assert in_flight.status_code == 200
        assert in_flight.json()["job_id"] == body["job_id"]

        allow_download_finish.set()
        assert worker_done.wait(timeout=5.0)

    final_job = client.get(f"/api/jobs/{body['job_id']}").json()
    assert final_job["status"] == "SUCCEEDED"
    assert adapter.calls == 1
    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        run = connection.execute("SELECT * FROM asr_runs WHERE id=?", (body["id"],)).fetchone()
        assert run["status"] == "SUCCEEDED"
        assert run["audio_sha256"] == expected_sha256


def test_async_download_failure_marks_not_submitted_and_refunds_credits(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    worker_done = threading.Event()

    with ThreadPoolExecutor(max_workers=1) as pool:
        def async_submit(task):
            def wrapped():
                try:
                    task()
                finally:
                    worker_done.set()

            return pool.submit(wrapped)

        client, database_path, episode_id, profile_id = episode_client(
            tmp_path,
            adapter,
            asr_episode_submit=async_submit,
        )
        (tmp_path / "data/audio/episode.wav").unlink()

        def broken_download(_manager: DownloadManager, _row) -> DownloadResult:
            raise RuntimeError("Upstream CDN connection reset")

        monkeypatch.setattr(DownloadManager, "download_one", broken_download)
        balance_before = client.get("/api/user/credits").json()["credits"]["balance"]

        response = client.post(
            f"/api/episodes/{episode_id}/process",
            json=process_payload(profile_id, "async-download-fail-01"),
        )
        assert response.status_code == 200
        assert worker_done.wait(timeout=5.0)

    assert adapter.calls == 0
    balance_after = client.get("/api/user/credits").json()["credits"]["balance"]
    assert balance_after == balance_before
    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        run = connection.execute("SELECT * FROM asr_runs").fetchone()
        assert run["status"] == "FAILED"
        assert run["request_outcome"] == "not_submitted"
        assert run["network_request_performed"] == 0


def test_duplicate_audio_sha256_reuses_verified_canonical_transcript_without_paid_asr(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    client, database_path, episode_a, profile_id = episode_client(tmp_path, adapter)
    source_wav = tmp_path / "data/audio/episode.wav"
    wav_bytes = source_wav.read_bytes()
    real_sha256 = hashlib.sha256(wav_bytes).hexdigest()

    first = client.post(
        f"/api/episodes/{episode_a}/process",
        json=process_payload(profile_id, "reuse-audio-sha-first"),
    )
    assert first.status_code == 200
    assert first.json()["status"] == "SUCCEEDED"
    assert adapter.calls == 1

    with sqlite3.connect(database_path) as connection:
        podcast_id = connection.execute(
            "SELECT podcast_id FROM episodes WHERE id=?", (episode_a,)
        ).fetchone()[0]
        episode_b = int(
            connection.execute(
                """
                INSERT INTO episodes(
                    podcast_id, guid, episode_key, title, published_at, description,
                    enclosure_url, enclosure_type, rss_item_hash, created_at, updated_at
                ) VALUES (?, 'episode-guid-b', 'episode-key-b', '逐集确认测试', CURRENT_TIMESTAMP,
                          '只使用测试媒体', 'https://example.test/episode.wav', 'audio/wav',
                          'episode-fixture-hash-b', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                RETURNING id
                """,
                (podcast_id,),
            ).fetchone()[0]
        )

    def download_same_bytes(manager: DownloadManager, row) -> DownloadResult:
        target = manager.audio_dir / f"dup-{row['id']}.wav"
        target.write_bytes(wav_bytes)
        manager.database.upsert_artifact(
            int(row["id"]),
            "audio",
            target,
            "succeeded",
            sha256=real_sha256,
            size_bytes=len(wav_bytes),
            model_or_tool_version="test-download",
        )
        return DownloadResult(
            episode_id=int(row["id"]),
            path=target,
            size_bytes=len(wav_bytes),
            sha256=real_sha256,
            duration_seconds=1.2,
            reused=False,
        )

    monkeypatch.setattr(DownloadManager, "download_one", download_same_bytes)

    second = client.post(
        f"/api/episodes/{episode_b}/process",
        json=process_payload(profile_id, "reuse-audio-sha-second"),
    )
    assert second.status_code == 200
    assert second.json()["status"] == "SUCCEEDED"
    assert adapter.calls == 1, "identical audio_sha256 + model + config must reuse transcript"
    assert second.json()["network_request_performed"] is False
    assert second.json()["audio_uploaded"] is False
    detail_b = client.get(f"/api/episodes/{episode_b}").json()
    assert len(detail_b["sentences"]) >= 1


def test_apple_catalog_resolve_fast_path_skips_external_network_when_already_cataloged(
    tmp_path: Path,
    monkeypatch,
) -> None:
    published_at = datetime(2026, 8, 30, tzinfo=UTC)
    apple = AppleResolution(
        collection_id="88801",
        feed_url="https://example.com/fast-catalog.xml",
        title="快速目录播客",
        author="作者",
        resolved_at=published_at,
        raw_json="{}",
    )
    feed = FeedResult(
        podcast=PodcastRecord(
            apple_collection_id="88801",
            title="快速目录播客",
            author="作者",
            description="播客长简介" * 80,
            image_url="https://example.com/cover.jpg",
            feed_url="https://example.com/fast-catalog.xml",
            resolved_at=published_at,
            raw_lookup_json='{"collectionId": 88801}',
        ),
        episodes=[
            EpisodeRecord(
                guid="apple:99901",
                episode_key="apple:99901",
                title="快速目录单集",
                published_at=published_at,
                description="单集超长说明" * 120,
                duration_seconds=1200,
                enclosure_url="https://example.com/fast.mp3",
                enclosure_type="audio/mpeg",
                episode_url="https://podcasts.apple.com/cn/podcast/id88801?i=99901",
                rss_item_hash="fast-hash-1",
            )
        ],
        requested_count=20,
        available_count=1,
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.resolve_apple_url",
        lambda _cid, timeout_seconds=30: apple,
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.fetch_rss",
        lambda *args, **kwargs: feed,
    )
    client = seeded_client(tmp_path)

    initial = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "podcast", "collection_id": "88801"},
    )
    assert initial.status_code == 200
    podcast_id = initial.json()["podcast_id"]

    def forbid_network(*_args, **_kwargs):
        raise AssertionError("cached public catalog resolution must not call external network")

    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.resolve_apple_url",
        forbid_network,
    )
    monkeypatch.setattr(
        "podcast_news_lab.library.apple_catalog_service.fetch_rss",
        forbid_network,
    )

    cached_podcast = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "podcast", "collection_id": "88801"},
    )
    assert cached_podcast.status_code == 200
    assert cached_podcast.json()["podcast_id"] == podcast_id

    cached_episode = client.post(
        "/api/apple/catalog/resolve",
        json={"kind": "episode", "collection_id": "88801", "track_id": "99901"},
    )
    assert cached_episode.status_code == 200
    assert cached_episode.json()["podcast_id"] == podcast_id
    assert cached_episode.json()["episode_id"] is not None

    podcast_detail = client.get(f"/api/podcasts/{podcast_id}").json()
    assert "raw_lookup_json" not in podcast_detail
    assert len(podcast_detail["description"]) >= 400


def test_safe_gzip_and_card_description_slimming_preserve_detail_and_ranges(
    tmp_path: Path,
) -> None:
    client: TestClient = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    long_podcast_desc = "播客完整介绍内容-" + ("深度的商业与科技访谈节目。" * 60)
    long_ep1_desc = "第一集完整节目说明-" + ("时间戳与嘉宾背景介绍。" * 80)
    long_ep2_desc = "关联推荐节目超长说明-" + ("详细章节参考链接。" * 80)
    with sqlite3.connect(database_path) as connection:
        connection.execute("UPDATE podcasts SET description=? WHERE id=1", (long_podcast_desc,))
        connection.execute("UPDATE episodes SET description=? WHERE id=1", (long_ep1_desc,))
        ep2_id = int(
            connection.execute(
                """
                INSERT INTO episodes(
                    podcast_id, guid, episode_key, title, published_at, description,
                    duration_seconds, enclosure_url, enclosure_type, rss_item_hash,
                    created_at, updated_at
                ) VALUES (
                    1, 'rel-guid-2', 'rel-key-2', '声动早咖啡关联测试集', '2026-08-29T08:00:00Z',
                    ?, 900, 'https://example.com/rel2.mp3', 'audio/mpeg', 'rel-hash-2',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                )
                RETURNING id
                """,
                (long_ep2_desc,),
            ).fetchone()[0]
        )
        corpus_ids = [
            row[0]
            for row in connection.execute(
                "SELECT id FROM search_corpora WHERE slug IN ('library', 'public')"
            ).fetchall()
        ]
        for cid in corpus_ids:
            connection.execute(
                """
                INSERT OR IGNORE INTO corpus_episode_memberships(
                    corpus_id, episode_id, discovery_source, processing_policy,
                    processing_status, added_at, last_seen_at
                ) VALUES (
                    ?, ?, 'test', 'metadata_only', 'SEARCHABLE',
                    CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
                )
                """,
                (cid, ep2_id),
            )
            connection.execute(
                """
                INSERT OR IGNORE INTO corpus_podcast_memberships(
                    corpus_id, podcast_id, discovery_source, added_at, last_seen_at
                ) VALUES (?, 1, 'test', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """,
                (cid,),
            )

    raw_resp = client.get("/api/episodes/1", headers={"Accept-Encoding": "gzip"})
    assert raw_resp.status_code == 200
    assert raw_resp.headers.get("content-encoding") == "gzip"
    assert "Accept-Encoding" in raw_resp.headers.get("vary", "")
    detail = raw_resp.json()
    assert detail["episode"]["description"] == long_ep1_desc
    assert detail["related"], "expected related episode candidate"
    for item in detail["related"]:
        assert len(item["description"]) <= 260

    podcast_eps = client.get("/api/discovery/podcasts/1/episodes?limit=10").json()
    assert podcast_eps
    for item in podcast_eps:
        if item["description"] is not None:
            assert len(item["description"]) <= 260

    range_resp = client.get(
        "/api/episodes/1/audio",
        headers={"Accept-Encoding": "gzip", "Range": "bytes=0-15"},
    )
    assert "content-encoding" not in range_resp.headers


def test_hosted_process_partition_includes_unlocked_episodes_and_runtime_index_exists(
    tmp_path: Path,
) -> None:
    from tests.api.test_user_isolation import hosted_users

    alice, _bob, database = hosted_users(tmp_path)
    assert isinstance(database, Database)
    with database.connect() as connection:
        idx = connection.execute(
            "SELECT name FROM sqlite_master WHERE type='index' "
            "AND name='idx_episodes_podcast_published'"
        ).fetchone()
        assert idx is not None

    before = alice.get("/api/episodes?state=process").json()
    assert [row["id"] for row in before] == []

    unlocked = alice.post("/api/episodes/1/unlock")
    assert unlocked.status_code == 200

    after = alice.get("/api/episodes?state=process").json()
    assert [row["id"] for row in after] == [1]
    assert after[0]["processed_at"] is not None


def test_async_pre_submit_non_runtime_exception_marks_not_submitted_and_refunds_credits(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    worker_done = threading.Event()

    with ThreadPoolExecutor(max_workers=1) as pool:
        def async_submit(task):
            def wrapped():
                try:
                    task()
                finally:
                    worker_done.set()

            return pool.submit(wrapped)

        client, database_path, episode_id, profile_id = episode_client(
            tmp_path,
            adapter,
            asr_episode_submit=async_submit,
        )
        (tmp_path / "data/audio/episode.wav").unlink()

        def invalid_redirect_url(_manager: DownloadManager, _row) -> DownloadResult:
            # httpx.InvalidURL inherits directly from Exception, not RuntimeError/OSError/ValueError
            raise httpx.InvalidURL("Invalid port in upstream redirect URL")

        monkeypatch.setattr(DownloadManager, "download_one", invalid_redirect_url)
        balance_before = client.get("/api/user/credits").json()["credits"]["balance"]

        response = client.post(
            f"/api/episodes/{episode_id}/process",
            json=process_payload(profile_id, "async-invalid-url-01"),
        )
        assert response.status_code == 200
        job_id = response.json()["job_id"]
        assert worker_done.wait(timeout=5.0)

    assert adapter.calls == 0
    job = client.get(f"/api/jobs/{job_id}").json()
    assert job["status"] == "FAILED"
    balance_after = client.get("/api/user/credits").json()["credits"]["balance"]
    assert balance_after == balance_before
    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        run = connection.execute("SELECT * FROM asr_runs").fetchone()
        assert run["status"] == "FAILED"
        assert run["request_outcome"] == "not_submitted"
        assert run["network_request_performed"] == 0


def test_nginx_proxy_snippet_preserves_top_level_headers_and_keepalive() -> None:
    repo_root = Path(__file__).resolve().parents[2]
    conf_text = (repo_root / "deploy/tencent-web/nginx-lintin.conf").read_text(encoding="utf-8")
    inc_text = (repo_root / "deploy/tencent-web/nginx-lintin-proxy.inc").read_text(
        encoding="utf-8"
    )

    assert "upstream lintin_api_backend {" in conf_text
    assert "server 127.0.0.1:8877;" in conf_text
    assert "keepalive 32;" in conf_text
    assert "upstream lintin_web_backend {" in conf_text
    assert "server 127.0.0.1:3000;" in conf_text
    assert "keepalive 16;" in conf_text

    def inspect_nginx_blocks(source: str) -> tuple[list[str], list[tuple[str, str]]]:
        top_headers: list[str] = []
        location_headers: list[tuple[str, str]] = []
        depth = 0
        current_location: str | None = None
        location_depth: int | None = None
        for raw_line in source.splitlines():
            line = raw_line.split("#", 1)[0].strip()
            if not line:
                continue
            loc_match = re.match(r"^location\s+([^{]+)\{", line)
            if loc_match and current_location is None:
                current_location = loc_match.group(1).strip()
                location_depth = depth
            if line.startswith("proxy_set_header "):
                if depth == 0:
                    top_headers.append(line)
                elif current_location is not None:
                    location_headers.append((current_location, line))
            depth += line.count("{") - line.count("}")
            if location_depth is not None and depth <= location_depth:
                current_location = None
                location_depth = None
        return top_headers, location_headers

    _conf_top, conf_loc_headers = inspect_nginx_blocks(conf_text)
    inc_top, inc_loc_headers = inspect_nginx_blocks(inc_text)

    assert conf_loc_headers == [], "location proxy_set_header drops outer forwarded headers"
    assert inc_loc_headers == [], "location proxy_set_header drops outer X-Forwarded-For/keepalive"
    expected_top = {
        "proxy_set_header Host $host;",
        "proxy_set_header X-Forwarded-Host $host;",
        "proxy_set_header X-Forwarded-For $remote_addr;",
        "proxy_set_header X-Forwarded-Proto https;",
        'proxy_set_header Connection "";',
        'proxy_set_header Accept-Encoding "";',
    }
    assert expected_top.issubset(set(inc_top))
    for unbuffered in (
        "location = /api/ask/stream",
        r"location ~ ^/api/(?:episodes/\d+|clips/[^/]+)/audio$",
        "location = /api/uploads",
    ):
        assert unbuffered in inc_text
