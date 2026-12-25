from __future__ import annotations

import sqlite3
from pathlib import Path

from tests.api.support import seeded_client


def test_episode_inbox_dismiss_is_independent_from_followed_updates(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, feed_url, resolved_at
            ) VALUES (2, '未关注播客', 'https://example.com/unfollowed.xml',
                      '2026-08-10T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, enclosure_url,
                rss_item_hash, created_at, updated_at
            ) VALUES (
                2, 2, 'episode-key-2', '未关注导入节目',
                '2026-08-10T00:00:00+00:00', 'https://example.com/second.mp3',
                'rss-hash-2', '2026-08-10T00:00:00+00:00',
                '2026-08-10T00:00:00+00:00'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT id, 2, 'test-import', 'on_demand', 'CATALOGED',
                   '2026-08-10T00:00:00+00:00', '2026-08-10T00:00:00+00:00'
            FROM search_corpora WHERE slug='library'
            """
        )
        connection.execute(
            """
            INSERT INTO user_episode_state(user_id, episode_id, in_inbox, updated_at)
            VALUES (1, 2, 1, '2026-08-10T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO user_podcast_state(user_id,
                podcast_id, starred, notifications_enabled, following, updated_at
            ) VALUES (1, 2, 0, 0, 0, '2026-08-10T00:00:00+00:00')
            """
        )

    assert [
        item["id"]
        for item in client.get("/api/episodes", params={"state": "inbox"}).json()
    ] == [1]
    assert [
        item["id"]
        for item in client.get("/api/episodes", params={"state": "updates"}).json()
    ] == [1]

    dismissed = client.post("/api/episodes/inbox/dismiss")
    assert dismissed.status_code == 200
    assert dismissed.json() == {"dismissed": 1}
    assert client.get("/api/episodes", params={"state": "inbox"}).json() == []
    assert [
        item["id"]
        for item in client.get("/api/episodes", params={"state": "updates"}).json()
    ] == [1]
    assert len(client.get("/api/episodes", params={"state": "all"}).json()) == 2
    with sqlite3.connect(database_path) as connection:
        assert connection.execute(
            "SELECT in_inbox FROM user_episode_state WHERE episode_id=2"
        ).fetchone()[0] == 1
    assert client.post("/api/episodes/inbox/dismiss").json() == {"dismissed": 0}


def test_episode_list_projects_youtube_media_and_truncates_description(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            "UPDATE episodes SET description=?, enclosure_type=?, enclosure_url=? WHERE id=1",
            (
                "<p>说明</p> " + ("很长的描述。" * 100),
                "video/youtube",
                "https://www.youtube.com/watch?v=abcdefghijk",
            ),
        )

    response = client.get("/api/episodes", params={"limit": 1})

    assert response.status_code == 200
    payload = response.json()[0]
    assert payload["media"] == {
        "kind": "youtube",
        "source_url": "https://www.youtube.com/watch?v=abcdefghijk",
        "youtube_video_id": "abcdefghijk",
    }
    assert len(payload["description"]) <= 260
