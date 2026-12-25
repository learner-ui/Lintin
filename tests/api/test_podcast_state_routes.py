from __future__ import annotations

import sqlite3
from pathlib import Path

from tests.api.support import seeded_client


def test_podcast_state_and_list_membership_are_persistent(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    updated = client.put(
        "/api/podcasts/1/state",
        json={"starred": True, "notifications_enabled": True, "following": False},
    )
    created = client.post("/api/lists", json={"name": "Morning", "description": None})
    assigned = client.put(f"/api/lists/{created.json()['id']}/podcasts/1")

    assert updated.status_code == 200
    assert updated.json()["starred"] == 1
    assert updated.json()["notifications_enabled"] == 1
    assert updated.json()["following"] == 0
    assert created.status_code == 200
    assert assigned.status_code == 200
    assert assigned.json()["podcast_count"] == 1
    assert assigned.json()["podcasts"][0]["id"] == 1

    detail = client.get("/api/podcasts/1").json()
    podcasts = client.get("/api/podcasts").json()
    lists = client.get("/api/lists").json()
    assert detail["list_id"] == created.json()["id"]
    assert detail["list_name"] == "Morning"
    assert detail["following"] == 0
    assert podcasts[0]["starred"] == 1
    assert podcasts[0]["following"] == 0
    assert podcasts[0]["episode_count"] > 0
    assert lists[0]["podcast_count"] == 1

    removed = client.delete("/api/podcasts/1/list")
    assert removed.status_code == 200
    assert client.get("/api/podcasts/1").json()["list_id"] is None

    unstarred = client.put("/api/podcasts/1/state", json={"starred": False})
    assert unstarred.status_code == 200
    assert unstarred.json()["starred"] == 0
    assert unstarred.json()["following"] == 0
    assert unstarred.json()["notifications_enabled"] == 1


def test_podcast_library_requires_explicit_user_intent(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, author, feed_url, resolved_at, raw_lookup_json
            ) VALUES (
                2, '只浏览过的播客', '公共目录作者',
                'https://example.com/discovered.xml',
                '2026-08-10T00:00:00+00:00', '{}'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, enclosure_url,
                rss_item_hash, created_at, updated_at
            ) VALUES (
                2, 2, 'episode-key-discovered', '公共目录节目',
                '2026-08-10T00:00:00+00:00',
                'https://example.com/discovered.mp3', 'rss-hash-discovered',
                '2026-08-10T00:00:00+00:00', '2026-08-10T00:00:00+00:00'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT id, 2, 'search-preview', 'metadata_only', 'CATALOGED',
                   '2026-08-10T00:00:00+00:00', '2026-08-10T00:00:00+00:00'
            FROM search_corpora WHERE slug='library'
            """
        )

    detail = client.get("/api/podcasts/2")
    podcasts = client.get("/api/podcasts")

    assert detail.status_code == 200
    assert detail.json()["following"] == 0
    assert [item["id"] for item in podcasts.json()] == [1]

    starred = client.put("/api/podcasts/2/state", json={"starred": True})

    assert starred.status_code == 200
    assert starred.json()["following"] == 0
    assert starred.json()["starred"] == 1
    assert {item["id"] for item in client.get("/api/podcasts").json()} == {1, 2}

    unstarred = client.put("/api/podcasts/2/state", json={"starred": False})

    assert unstarred.status_code == 200
    assert unstarred.json()["following"] == 0
    assert [item["id"] for item in client.get("/api/podcasts").json()] == [1]
