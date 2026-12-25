from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.web_api import create_app


def _record_user_processing(
    connection: sqlite3.Connection,
    episode_id: int,
    requested_at: str = "2026-08-14T00:00:00+00:00",
) -> None:
    job_id = f"user-process-job-{episode_id}"
    run_id = f"user-process-run-{episode_id}"
    connection.execute(
        """
        INSERT INTO processing_jobs(
            id, episode_id, kind, status, command_json, created_at, finished_at
        ) VALUES (?, ?, 'ASR_EPISODE_TRANSCRIPTION', 'SUCCEEDED', '{}', ?, ?)
        """,
        (job_id, episode_id, requested_at, requested_at),
    )
    connection.execute(
        """
        INSERT INTO asr_runs(
            id, processing_job_id, attempt, confirmation_id, purpose,
            provider_type, model, audio_sha256, config_sha256, status,
            request_outcome, safe_to_failover, audio_duration_seconds,
            network_request_performed, audio_uploaded, created_at, finished_at,
            episode_id
        ) VALUES (?, ?, 1, ?, 'EPISODE_TRANSCRIPTION', 'local', 'fixture',
                  ?, ?, 'SUCCEEDED', 'accepted', 0, 1, 0, 0, ?, ?, ?)
        """,
        (
            run_id,
            job_id,
            f"user-confirmed-episode-{episode_id}",
            "a" * 64,
            "b" * 64,
            requested_at,
            requested_at,
            episode_id,
        ),
    )
    connection.execute(
        """
        INSERT INTO user_episode_processing_requests(
            asr_run_id, episode_id, actor_scope, mode, include_ai, requested_at
        ) VALUES (?, ?, 'local_user', 'faithful', 0, ?)
        """,
        (run_id, episode_id, requested_at),
    )


def _client(tmp_path: Path) -> tuple[TestClient, Path]:
    database_path = tmp_path / "library.sqlite3"
    audio_path = tmp_path / "data" / "audio" / "episode-2.mp3"
    audio_path.parent.mkdir(parents=True, exist_ok=True)
    audio_path.write_bytes(b"ID3\x04\x00\x00complete-audio-fixture")
    app = create_app(
        database_path=database_path,
        data_root=tmp_path / "data",
        secret_store=MemorySecretStore(),
    )
    with sqlite3.connect(database_path) as connection:
        connection.executemany(
            """
            INSERT INTO podcasts(
                id, title, author, image_url, feed_url, resolved_at
            ) VALUES (?, ?, ?, ?, ?, '2026-08-14T00:00:00+00:00')
            """,
            [
                (1, "我的节目", "Local", None, "https://local.example/feed.xml"),
                (2, "公共科技", "Public A", "https://img.example/a.png", "https://a.example/feed.xml"),
                (3, "公共商业", "Public B", "https://img.example/b.png", "https://b.example/feed.xml"),
            ],
        )
        connection.execute(
            """
            INSERT INTO user_podcast_state(user_id,
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES (1, 1, 0, 0, 1, '2026-08-14T00:00:00+00:00')
            """
        )
        connection.executemany(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)
            """,
            [
                (
                    1,
                    1,
                    "local",
                    "本地单集",
                    "2026-08-10T00:00:00+00:00",
                    "https://local.example/1.mp3",
                    "local",
                    "2026-08-10T00:00:00+00:00",
                    "2026-08-10T00:00:00+00:00",
                ),
                (
                    2,
                    2,
                    "public-a-1",
                    "科技新节目",
                    "2026-08-14T00:00:00+00:00",
                    "https://a.example/1.mp3",
                    "a1",
                    "2026-08-14T00:00:00+00:00",
                    "2026-08-14T00:00:00+00:00",
                ),
                (
                    3,
                    2,
                    "public-a-2",
                    "科技旧节目",
                    "2026-08-12T00:00:00+00:00",
                    "https://a.example/2.mp3",
                    "a2",
                    "2026-08-12T00:00:00+00:00",
                    "2026-08-12T00:00:00+00:00",
                ),
                (
                    4,
                    3,
                    "public-b-1",
                    "商业新节目",
                    "2026-08-13T00:00:00+00:00",
                    "https://b.example/1.mp3",
                    "b1",
                    "2026-08-13T00:00:00+00:00",
                    "2026-08-13T00:00:00+00:00",
                ),
            ],
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            ) SELECT id, 1, 'test', 'on_demand', 'CATALOGED',
                     '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00'
              FROM search_corpora WHERE slug='library'
            """
        )
        connection.executemany(
            """
            INSERT INTO segments(episode_id, start_seconds, end_seconds, text)
            VALUES (?, 0, 1, ?)
            """,
            [(2, "complete raw transcript"), (3, "missing audio raw transcript")],
        )
        connection.executemany(
            """
            INSERT INTO transcript_chunks(
                episode_id, position, start_seconds, end_seconds, text,
                source_layer, index_version, created_at, updated_at
            ) VALUES (?, 0, 0, 1, ?, 'corrected', 'test-v1',
                      '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00')
            """,
            [(2, "complete corrected transcript"), (3, "missing audio corrected transcript")],
        )
        connection.executemany(
            """
            INSERT INTO artifacts(
                episode_id, kind, path, size_bytes, status, created_at
            ) VALUES (?, 'audio', ?, ?, 'succeeded', '2026-08-14T00:00:00+00:00')
            """,
            [
                (2, str(audio_path), audio_path.stat().st_size),
                (3, str(tmp_path / "data" / "audio" / "missing.mp3"), 128),
            ],
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            ) SELECT corpus.id, episode.id, 'apple-top', 'metadata_only', 'CATALOGED',
                     '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00'
              FROM search_corpora corpus
              JOIN episodes episode ON episode.id IN (2, 3, 4)
             WHERE corpus.slug='public'
            """
        )
        connection.execute(
            """
            UPDATE corpus_episode_memberships
            SET processing_status='SEARCHABLE',
                searchable_at='2026-08-14T00:00:00+00:00'
            WHERE episode_id IN (2, 3)
              AND corpus_id=(SELECT id FROM search_corpora WHERE slug='public')
            """
        )
        _record_user_processing(connection, 2)
        _record_user_processing(connection, 3)
        connection.execute(
            """
            INSERT INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) SELECT corpus.id, podcast.id, 'apple-top',
                     '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00'
              FROM search_corpora corpus
              JOIN podcasts podcast ON podcast.id IN (2, 3)
             WHERE corpus.slug='public'
            """
        )
        snapshot = connection.execute(
            """
            INSERT INTO discovery_snapshots(
                provider, storefront, kind, source_url, status,
                fetched_at, item_count
            ) VALUES ('apple-marketing-tools', 'us', 'POPULAR_PODCASTS',
                      'https://rss.marketingtools.apple.com/example',
                      'SUCCEEDED', '2026-08-14T00:00:00+00:00', 2)
            """
        ).lastrowid
        connection.executemany(
            """
            INSERT INTO discovery_podcast_rankings(
                snapshot_id, position, podcast_id, external_id, categories_json
            ) VALUES (?, ?, ?, ?, ?)
            """,
            [
                (snapshot, 1, 2, "apple-2", json.dumps(["Technology"])),
                (snapshot, 2, 3, "apple-3", json.dumps(["Business"])),
            ],
        )
        connection.execute(
            """
            INSERT INTO discovery_collections(
                id, name, description, curator_name, selection_basis,
                sort_order, is_published, created_at, updated_at
            ) VALUES ('editor-picks', '编辑精选', '跨分类人工策展', 'Local editor',
                      'manual_editorial_v1', 1, 1,
                      '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00')
            """
        )
        connection.executemany(
            """
            INSERT INTO discovery_collection_episodes(
                collection_id, episode_id, position, added_at
            ) VALUES ('editor-picks', ?, ?, '2026-08-14T00:00:00+00:00')
            """,
            [(4, 1), (2, 2), (3, 3)],
        )
    return TestClient(app), database_path


def test_home_discovery_uses_only_public_catalog_and_exposes_ranking_basis(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)

    response = client.get("/api/discovery/home?storefront=us")

    assert response.status_code == 200
    payload = response.json()
    assert [item["id"] for item in payload["popular_podcasts"]] == [2, 3]
    assert [item["id"] for item in payload["popular_episodes"]] == [2, 4, 3]
    assert [item["id"] for item in payload["latest"]] == [2]
    assert all(item["id"] != 1 for item in payload["for_you"])
    assert [item["name"] for item in payload["collections"]] == ["编辑精选"]
    assert [item["id"] for item in payload["collections"][0]["episodes"]] == [4, 2, 3]
    assert payload["collections"][0]["episode_count"] == 3
    assert payload["collections"][0]["selection_basis"] == "manual_editorial_v1"
    assert payload["metadata"]["provider"] == "apple-marketing-tools"
    assert payload["metadata"]["public_podcast_count"] == 2
    assert payload["metadata"]["public_episode_count"] == 3
    assert payload["metadata"]["ranking_basis"]["popular_episodes"] == (
        "ranked_podcast_recent_episode_round_robin_v1"
    )
    assert payload["metadata"]["ranking_basis"]["latest"] == (
        "explicit_user_processed_complete_v3"
    )

    filtered = client.get("/api/discovery/podcasts?category=Technology")
    assert filtered.status_code == 200
    assert [item["id"] for item in filtered.json()] == [2]

    collections = client.get("/api/discovery/collections")
    assert collections.status_code == 200
    assert [item["id"] for item in collections.json()] == ["editor-picks"]

    detail = client.get("/api/discovery/collections/editor-picks")
    assert detail.status_code == 200
    assert [item["id"] for item in detail.json()["episodes"]] == [4, 2, 3]
    assert detail.json()["episodes"][1]["processing_status"] == "SEARCHABLE"

    missing = client.get("/api/discovery/collections/missing")
    assert missing.status_code == 404


def test_latest_orders_by_user_processing_time_and_still_requires_real_media(
    tmp_path: Path,
) -> None:
    client, database_path = _client(tmp_path)
    missing_audio = tmp_path / "data" / "audio" / "missing.mp3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            UPDATE processing_jobs
            SET finished_at='2026-08-15T00:00:00+00:00'
            WHERE kind='ASR_EPISODE_TRANSCRIPTION' AND episode_id=2
            """,
        )
        connection.execute(
            """
            UPDATE processing_jobs
            SET finished_at='2026-08-16T00:00:00+00:00'
            WHERE kind='ASR_EPISODE_TRANSCRIPTION' AND episode_id=3
            """,
        )

    before_media_exists = client.get("/api/discovery/home?storefront=us").json()
    assert [item["id"] for item in before_media_exists["latest"]] == [2]

    missing_audio.write_bytes(b"ID3\x04\x00\x00late-processed-audio-fixture")
    after_media_exists = client.get("/api/discovery/home?storefront=us").json()
    assert [item["id"] for item in after_media_exists["latest"]] == [3, 2]
    assert after_media_exists["latest"][0]["published_at"] < (
        after_media_exists["latest"][1]["published_at"]
    )


def test_latest_excludes_complete_transcripts_without_a_user_processing_request(
    tmp_path: Path,
) -> None:
    client, database_path = _client(tmp_path)
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            "DELETE FROM user_episode_processing_requests WHERE episode_id=2"
        )
        assert connection.execute(
            "SELECT COUNT(*) FROM asr_runs WHERE episode_id=2 AND status='SUCCEEDED'"
        ).fetchone()[0] == 1

    payload = client.get("/api/discovery/home?storefront=us").json()

    assert payload["latest"] == []
    assert any(item["id"] == 2 for item in payload["popular_episodes"])


def test_latest_includes_migrated_episodes_whose_knowledge_generation_succeeded(
    tmp_path: Path,
) -> None:
    """Episodes processed elsewhere arrive with results but without local request rows."""
    client, database_path = _client(tmp_path)
    run_sql = """INSERT INTO ai_runs(id, task, episode_id, input_sha256, provider_name,
        base_url, api_mode, model, reasoning_effort, prompt_version, status, started_at,
        finished_at) VALUES (?, 'knowledge', 2, 'x', 'p', 'u', 'm', 'm', 'low', 'v', ?,
        '2026-08-14T00:00:00+00:00', '2026-08-14T00:02:00+00:00')"""
    with sqlite3.connect(database_path) as connection:
        connection.execute("DELETE FROM user_episode_processing_requests WHERE episode_id=2")
        connection.execute(run_sql, ("k-failed", "FAILED"))
    assert client.get("/api/discovery/home?storefront=us").json()["latest"] == []
    with sqlite3.connect(database_path) as connection:
        connection.execute(run_sql, ("k-ok", "SUCCEEDED"))
    latest = client.get("/api/discovery/home?storefront=us").json()["latest"]
    assert [item["id"] for item in latest] == [2]


def test_latest_includes_user_processed_library_episode_without_public_membership(
    tmp_path: Path,
) -> None:
    client, database_path = _client(tmp_path)
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            DELETE FROM corpus_episode_memberships
            WHERE episode_id=2
              AND corpus_id=(SELECT id FROM search_corpora WHERE slug='public')
            """
        )

    payload = client.get("/api/discovery/home?storefront=us").json()

    assert [item["id"] for item in payload["latest"]] == [2]


def test_latest_uses_a_stable_video_thumbnail_for_user_processed_youtube(
    tmp_path: Path,
) -> None:
    client, database_path = _client(tmp_path)
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO episode_import_metadata(
                episode_id, source_type, source_url, visibility,
                created_at, updated_at
            ) VALUES (2, 'youtube', 'https://www.youtube.com/watch?v=video-fixture',
                      'private', '2026-08-14T00:00:00+00:00',
                      '2026-08-14T00:00:00+00:00')
            """
        )

    latest = client.get("/api/discovery/episodes?kind=latest&limit=10").json()

    assert latest[0]["source_provider"] == "youtube"
    assert latest[0]["episode_image_url"] == (
        "https://i.ytimg.com/vi/video-fixture/hqdefault.jpg"
    )


def test_library_endpoints_do_not_leak_public_catalog_items(tmp_path: Path) -> None:
    client, _ = _client(tmp_path)

    podcasts = client.get("/api/podcasts")
    episodes = client.get("/api/episodes")

    assert podcasts.status_code == 200
    assert episodes.status_code == 200
    assert [item["id"] for item in podcasts.json()] == [1]
    assert [item["id"] for item in episodes.json()] == [1]


def test_public_podcast_detail_uses_public_episodes_without_claiming_library_membership(
    tmp_path: Path,
) -> None:
    client, _ = _client(tmp_path)

    detail = client.get("/api/podcasts/2")
    episodes = client.get("/api/discovery/podcasts/2/episodes?limit=10")

    assert detail.status_code == 200
    assert detail.json()["in_library"] is False
    assert detail.json()["in_public"] is True
    assert detail.json()["library_episodes"] == 0
    assert detail.json()["public_episodes"] == 2
    assert episodes.status_code == 200
    assert [item["id"] for item in episodes.json()] == [2, 3]


def test_discovery_returns_honest_empty_rankings_without_external_snapshot(tmp_path: Path) -> None:
    database_path = tmp_path / "empty.sqlite3"
    app = create_app(
        database_path=database_path,
        data_root=tmp_path / "data-empty",
        secret_store=MemorySecretStore(),
    )

    response = TestClient(app).get("/api/discovery/home")

    assert response.status_code == 200
    payload = response.json()
    assert payload["popular_podcasts"] == []
    assert payload["popular_episodes"] == []
    assert payload["for_you"] == []
    assert payload["latest"] == []
    assert payload["metadata"]["provider"] is None


def test_default_discovery_interleaves_latest_storefront_snapshots_and_deduplicates(
    tmp_path: Path,
) -> None:
    client, database_path = _client(tmp_path)
    with sqlite3.connect(database_path) as connection:
        connection.executemany(
            """
            INSERT INTO podcasts(
                id, title, author, image_url, feed_url, resolved_at
            ) VALUES (?, ?, ?, ?, ?, '2026-08-14T00:00:00+00:00')
            """,
            [
                (4, "中文头部播客", "CN", None, "https://cn.example/feed.xml"),
                (5, "香港热门播客", "HK", None, "https://hk.example/feed.xml"),
            ],
        )
        connection.executemany(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?)
            """,
            [
                (
                    5,
                    4,
                    "cn-1",
                    "中文热门单集",
                    "2026-08-14T01:00:00+00:00",
                    "https://cn.example/1.mp3",
                    "cn1",
                    "2026-08-14T01:00:00+00:00",
                    "2026-08-14T01:00:00+00:00",
                ),
                (
                    6,
                    5,
                    "hk-1",
                    "香港热门单集",
                    "2026-08-14T02:00:00+00:00",
                    "https://hk.example/1.mp3",
                    "hk1",
                    "2026-08-14T02:00:00+00:00",
                    "2026-08-14T02:00:00+00:00",
                ),
            ],
        )
        connection.executemany(
            """
            INSERT INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) SELECT id, ?, 'apple-top',
                     '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00'
              FROM search_corpora WHERE slug='public'
            """,
            [(4,), (5,)],
        )
        connection.executemany(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            ) SELECT id, ?, 'apple-top', 'metadata_only', 'CATALOGED',
                     '2026-08-14T00:00:00+00:00', '2026-08-14T00:00:00+00:00'
              FROM search_corpora WHERE slug='public'
            """,
            [(5,), (6,)],
        )
        cn_snapshot = connection.execute(
            """
            INSERT INTO discovery_snapshots(
                provider, storefront, kind, source_url, status,
                fetched_at, item_count
            ) VALUES ('apple-marketing-tools', 'cn', 'POPULAR_PODCASTS',
                      'https://rss.marketingtools.apple.com/cn',
                      'SUCCEEDED', '2026-08-14T01:00:00+00:00', 2)
            """
        ).lastrowid
        hk_snapshot = connection.execute(
            """
            INSERT INTO discovery_snapshots(
                provider, storefront, kind, source_url, status,
                fetched_at, item_count
            ) VALUES ('apple-marketing-tools', 'hk', 'POPULAR_PODCASTS',
                      'https://rss.marketingtools.apple.com/hk',
                      'SUCCEEDED', '2026-08-14T02:00:00+00:00', 1)
            """
        ).lastrowid
        connection.executemany(
            """
            INSERT INTO discovery_podcast_rankings(
                snapshot_id, position, podcast_id, external_id, categories_json
            ) VALUES (?, ?, ?, ?, ?)
            """,
            [
                (cn_snapshot, 1, 4, "apple-cn-4", json.dumps(["Society"])),
                (cn_snapshot, 2, 2, "apple-2", json.dumps(["Technology"])),
                (hk_snapshot, 1, 5, "apple-hk-5", json.dumps(["Business"])),
            ],
        )

    response = client.get("/api/discovery/home")

    assert response.status_code == 200
    payload = response.json()
    # v4 (ADR 0002): podcast 2 charts in both cn (#2) and us (#1), so fused rank beats
    # podcast 4's single cn #1; each podcast still appears once.
    assert [item["id"] for item in payload["popular_podcasts"]] == [2, 4, 5, 3]
    assert [item["rank"] for item in payload["popular_podcasts"]] == [1, 2, 3, 4]
    assert [item["source_storefront"] for item in payload["popular_podcasts"]] == [
        "cn",
        "cn",
        "hk",
        "us",
    ]
    # The shown source is the chart contributing most: podcast 2's cn #2 (weight 4).
    assert [item["source_rank"] for item in payload["popular_podcasts"]] == [2, 1, 1, 2]
    # One best episode per podcast in v4 order first, then second episodes (diversity).
    assert [item["id"] for item in payload["popular_episodes"]] == [2, 5, 6, 4, 3]
    metadata = payload["metadata"]
    assert metadata["storefront"] is None
    assert metadata["storefronts"] == ["cn", "hk", "us"]
    assert [item["storefront"] for item in metadata["source_snapshots"]] == [
        "cn",
        "hk",
        "us",
    ]
    assert metadata["ranking_basis"]["popular_podcasts"] == (
        "weighted_provider_scope_interleave_v2"
    )
    assert metadata["providers"] == ["apple-marketing-tools"]
    assert metadata["source_count"] == 3

    us_only = client.get("/api/discovery/podcasts?storefront=us")
    assert us_only.status_code == 200
    assert [item["id"] for item in us_only.json()] == [2, 3]
    assert [item["source_rank"] for item in us_only.json()] == [1, 2]


def test_same_scope_providers_are_interleaved_and_all_snapshots_remain_auditable(
    tmp_path: Path,
) -> None:
    client, database_path = _client(tmp_path)
    with sqlite3.connect(database_path) as connection:
        podcast_index_snapshot = connection.execute(
            """
            INSERT INTO discovery_snapshots(
                provider, storefront, kind, source_url, status,
                fetched_at, expires_at, item_count
            ) VALUES ('podcast-index', 'us', 'POPULAR_PODCASTS',
                      'https://api.podcastindex.org/api/1.0/podcasts/trending?lang=en',
                      'SUCCEEDED', '2026-08-14T03:00:00+00:00',
                      '2026-08-14T05:00:00+00:00', 2)
            """
        ).lastrowid
        connection.executemany(
            """
            INSERT INTO discovery_podcast_rankings(
                snapshot_id, position, podcast_id, external_id,
                categories_json, provider_score
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    podcast_index_snapshot,
                    1,
                    3,
                    "pi-3",
                    json.dumps(["Society"]),
                    91.0,
                ),
                (
                    podcast_index_snapshot,
                    2,
                    2,
                    "pi-2",
                    json.dumps(["Technology"]),
                    73.0,
                ),
            ],
        )

    response = client.get("/api/discovery/home?storefront=us")

    assert response.status_code == 200
    payload = response.json()
    assert [item["id"] for item in payload["popular_podcasts"]] == [2, 3]
    assert [item["source_provider"] for item in payload["popular_podcasts"]] == [
        "apple-marketing-tools",
        "podcast-index",
    ]
    assert [item["source_score"] for item in payload["popular_podcasts"]] == [None, 91.0]
    assert payload["popular_episodes"][1]["source_provider"] == "podcast-index"
    assert payload["popular_episodes"][1]["source_score"] == 91.0
    metadata = payload["metadata"]
    assert metadata["provider"] is None
    assert metadata["storefront"] == "us"
    assert metadata["providers"] == ["apple-marketing-tools", "podcast-index"]
    assert metadata["source_count"] == 2
    assert [item["provider"] for item in metadata["source_snapshots"]] == [
        "apple-marketing-tools",
        "podcast-index",
    ]
    assert metadata["ranking_basis"]["popular_podcasts"] == (
        "weighted_provider_scope_interleave_v2"
    )
    assert metadata["ranking_basis"]["source_mix_policy"] == (
        "storefront_weight_then_provider_round_robin_v2"
    )
