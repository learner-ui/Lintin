from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from tests.api.support import seeded_client


def test_imports_require_explicit_user_origin_for_batch_urls(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.executemany(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, enclosure_url,
                rss_item_hash, created_at, updated_at
            ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    9,
                    "provenance-feed-legacy",
                    "旧批量 Feed",
                    "2026-08-22T00:00:00+00:00",
                    "https://example.com/legacy.mp3",
                    "provenance-legacy",
                    "2026-08-22T00:00:00+00:00",
                    "2026-08-22T00:00:00+00:00",
                ),
                (
                    10,
                    "provenance-feed-user",
                    "用户主动导入 Feed",
                    "2026-08-23T00:00:00+00:00",
                    "https://example.com/user.mp3",
                    "provenance-user",
                    "2026-08-23T00:00:00+00:00",
                    "2026-08-23T00:00:00+00:00",
                ),
                (
                    11,
                    "provenance-channel-legacy",
                    "旧频道批次",
                    "2026-08-24T00:00:00+00:00",
                    "https://example.com/channel.mp3",
                    "provenance-channel",
                    "2026-08-24T00:00:00+00:00",
                    "2026-08-24T00:00:00+00:00",
                ),
                (
                    12,
                    "provenance-video-legacy",
                    "旧单集直链",
                    "2026-08-25T00:00:00+00:00",
                    "https://example.com/video.mp3",
                    "provenance-video",
                    "2026-08-25T00:00:00+00:00",
                    "2026-08-25T00:00:00+00:00",
                ),
                (
                    13,
                    "provenance-feed-failed",
                    "失败导入不应出现",
                    "2026-08-26T00:00:00+00:00",
                    "https://example.com/failed.mp3",
                    "provenance-failed",
                    "2026-08-26T00:00:00+00:00",
                    "2026-08-26T00:00:00+00:00",
                ),
            ],
        )
        connection.executemany(
            """
            INSERT INTO processing_jobs(
                id, kind, status, command_json, created_at, finished_at
            ) VALUES (?, 'IMPORT_PODCAST', 'SUCCEEDED', ?, ?, ?)
            """,
            [
                (
                    "user-import-job-10",
                    json.dumps(
                        [
                            "pnlab",
                            "fetch",
                            "https://feeds.example.com/user.xml",
                            "--record-import",
                            "--user-initiated-import",
                            "--import-request-id",
                            "request-user-10",
                        ]
                    ),
                    "2026-08-23T00:00:00+00:00",
                    "2026-08-23T00:00:01+00:00",
                ),
            ],
        )
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, kind, status, command_json, created_at, finished_at, error_message
            ) VALUES (?, 'IMPORT_PODCAST', 'FAILED', ?, ?, ?, ?)
            """,
            (
                "user-import-job-13",
                json.dumps(
                    [
                        "pnlab",
                        "fetch",
                        "https://feeds.example.com/failed.xml",
                        "--record-import",
                        "--user-initiated-import",
                        "--import-request-id",
                        "request-user-13",
                    ]
                ),
                "2026-08-26T00:00:00+00:00",
                "2026-08-26T00:00:01+00:00",
                "fixture failure",
            ),
        )
        connection.executemany(
            """
            INSERT INTO episode_import_metadata(
                episode_id, source_type, source_url, request_url, visibility,
                import_request_id, request_origin, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'private', ?, ?, ?, ?)
            """,
            [
                (
                    9,
                    "rss",
                    "https://feeds.example.com/show.xml",
                    "https://feeds.example.com/show.xml",
                    None,
                    "unknown",
                    "2026-08-22T00:00:00+00:00",
                    "2026-08-22T00:00:00+00:00",
                ),
                (
                    10,
                    "rss",
                    "https://feeds.example.com/user.xml",
                    "https://feeds.example.com/user.xml",
                    "request-user-10",
                    "user",
                    "2026-08-23T00:00:00+00:00",
                    "2026-08-23T00:00:00+00:00",
                ),
                (
                    11,
                    "youtube",
                    "https://www.youtube.com/channel/legacy",
                    "https://www.youtube.com/channel/legacy",
                    None,
                    "unknown",
                    "2026-08-24T00:00:00+00:00",
                    "2026-08-24T00:00:00+00:00",
                ),
                (
                    12,
                    "youtube",
                    "https://youtube.com/watch?v=legacy-video",
                    "https://youtube.com/watch?v=legacy-video",
                    None,
                    "unknown",
                    "2026-08-25T00:00:00+00:00",
                    "2026-08-25T00:00:00+00:00",
                ),
                (
                    13,
                    "rss",
                    "https://feeds.example.com/failed.xml",
                    "https://feeds.example.com/failed.xml",
                    "request-user-13",
                    "user",
                    "2026-08-26T00:00:00+00:00",
                    "2026-08-26T00:00:00+00:00",
                ),
            ],
        )

    response = client.get("/api/episodes", params={"state": "imports", "limit": 50})

    assert response.status_code == 200
    ids = [item["id"] for item in response.json()]
    # The concrete legacy video remains compatible, while ambiguous old
    # feed/channel rows and a failed explicit request stay hidden.
    assert ids == [12, 10]
