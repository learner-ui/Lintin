import sqlite3

from tests.api.support import seeded_client


def test_podcast_catalog_shows_public_refresh_without_adding_to_library(tmp_path):
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("""INSERT INTO episodes(
            id,podcast_id,episode_key,title,published_at,enclosure_url,rss_item_hash,created_at,updated_at
            ) VALUES(2,1,'fresh','新一期','2026-09-15','https://example.com/new.mp3','new','now','now')""")
        connection.execute("""INSERT INTO corpus_episode_memberships(
            corpus_id,episode_id,discovery_source,processing_policy,processing_status,added_at,last_seen_at
            ) SELECT id,2,'rss','on_demand','CATALOGED','now','now'
            FROM search_corpora WHERE slug='public'""")
        connection.execute(
            "UPDATE user_episode_state SET starred=1,queued=1,play_position_seconds=17 "
            "WHERE episode_id=1"
        )
    assert [row["id"] for row in client.get("/api/episodes?podcast_id=1").json()] == [1]
    response = client.get("/api/episodes?scope=catalog&podcast_id=1")
    assert response.status_code == 200
    rows = response.json()
    assert [row["id"] for row in rows] == [2, 1]
    assert not rows[0]["in_library"] and not rows[0]["workspace_ready"]
    assert rows[1]["starred"] == rows[1]["queued"] == rows[1]["in_library"] == 1
    assert rows[1]["play_position_seconds"] == 17
    assert len(client.get("/api/episodes?podcast_id=1").json()) == 1
    assert client.get("/api/episodes?scope=catalog").status_code == 422
    assert client.get("/api/episodes?scope=catalog&podcast_id=1&state=history").status_code == 422
    assert client.get("/api/episodes?scope=catalog&podcast_id=999").json() == []
