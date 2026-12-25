import sqlite3

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.related_store import EpisodeRelatedStore
from tests.api.support import seeded_client


def seed_candidates(tmp_path):
    client = seeded_client(tmp_path)
    database = Database(tmp_path / "library.sqlite3")
    with database.connect() as connection:
        connection.execute("UPDATE episodes SET title='国际足联商业权益' WHERE id=1")
        original = dict(connection.execute("SELECT * FROM episodes WHERE id=1").fetchone())
        for episode_id in [4, 2, 3]:
            row = {
                **original,
                "id": episode_id,
                "guid": None,
                "episode_key": f"related-{episode_id}",
                "title": "国际足联商业权益更新",
            }
            connection.execute(
                f"INSERT INTO episodes ({','.join(row)}) VALUES ({','.join('?' for _ in row)})",
                list(row.values()),
            )
        for episode_id, slug in [(2, "library"), (2, "public"), (3, "public"), (4, "library")]:
            connection.execute(
                """INSERT INTO corpus_episode_memberships
                (corpus_id,episode_id,discovery_source,processing_policy,processing_status,
                 added_at,last_seen_at)
                SELECT id,?,'test','on_demand','CATALOGED','test','test'
                FROM search_corpora WHERE slug=?""",
                (episode_id, slug),
            )
    return client, database


def test_candidates_are_ordered_unique_library_only_and_exclude_target(tmp_path):
    _, database = seed_candidates(tmp_path)
    store = EpisodeRelatedStore(database)
    rows = store.candidates(1)
    assert [row["id"] for row in rows] == [2, 4]
    assert [row["id"] for row in store.candidates(2)] == [1, 4]
    assert set(rows[0]) == {
        "id",
        "podcast_id",
        "title",
        "description",
        "published_at",
        "duration_seconds",
        "podcast_title",
        "podcast_image_url",
        "episode_image_url",
    }


def test_warm_related_still_reflects_artwork_metadata_and_membership_changes(tmp_path):
    client, database = seed_candidates(tmp_path)
    url = "/api/episodes/1/related"
    before = client.get(url).json()
    assert {row["id"] for row in before} == {2, 4}
    assert client.get(url).json() == before
    with database.connect() as connection:
        connection.execute("UPDATE episodes SET image_url='episode-new.png' WHERE id=2")
        connection.execute("UPDATE podcasts SET title='New podcast',image_url='podcast-new.png'")
    updated = client.get(url).json()
    row = next(row for row in updated if row["id"] == 2)
    assert row["episode_image_url"] == "episode-new.png"
    assert row["podcast_title"] == "New podcast"
    assert row["podcast_image_url"] == "podcast-new.png"
    with database.connect() as connection:
        connection.execute("DELETE FROM corpus_episode_memberships WHERE episode_id=4")
    assert [row["id"] for row in client.get(url).json()] == [2]
    with database.connect() as connection:
        connection.execute("UPDATE episodes SET title='完全不同的内容' WHERE id=2")
    assert client.get(url).json() == []


def test_membership_schema_enforces_uniqueness_used_by_query(tmp_path):
    _, database = seed_candidates(tmp_path)
    with database.connect() as connection:
        try:
            connection.execute("""INSERT INTO corpus_episode_memberships
                SELECT * FROM corpus_episode_memberships WHERE episode_id=4""")
        except sqlite3.IntegrityError:
            pass
        else:
            raise AssertionError("Related reads rely on unique corpus/episode membership")
