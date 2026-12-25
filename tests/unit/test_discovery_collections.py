from __future__ import annotations

from datetime import UTC, datetime

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def _database(tmp_path) -> tuple[Database, int, int]:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    public_id = database.upsert_podcast(
        PodcastRecord(
            title="Public podcast",
            feed_url="https://example.com/public.xml",
            resolved_at=datetime.now(UTC),
        )
    )
    private_id = database.upsert_podcast(
        PodcastRecord(
            title="Private podcast",
            feed_url="https://example.com/private.xml",
            resolved_at=datetime.now(UTC),
        )
    )
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) SELECT id, ?, 'test', '2026-08-14T00:00:00+00:00',
                     '2026-08-14T00:00:00+00:00'
              FROM search_corpora WHERE slug='public'
            """,
            (public_id,),
        )
    public_episode_id = database.upsert_episodes(
        public_id,
        [
            EpisodeRecord(
                episode_key="public",
                title="Public episode",
                published_at=datetime.now(UTC),
                enclosure_url="https://example.com/public.mp3",
                rss_item_hash="public",
            )
        ],
        corpus_slug="public",
    )[0]
    private_episode_id = database.upsert_episodes(
        private_id,
        [
            EpisodeRecord(
                episode_key="private",
                title="Private episode",
                published_at=datetime.now(UTC),
                enclosure_url="https://example.com/private.mp3",
                rss_item_hash="private",
            )
        ],
    )[0]
    return database, public_episode_id, private_episode_id


def test_editorial_collection_round_trip_is_ordered_and_auditable(tmp_path) -> None:
    database, public_episode_id, _ = _database(tmp_path)
    store = SQLiteDiscoveryStore(database)

    store.replace_editorial_collection(
        collection_id="Chinese_Picks",
        name=" 华语精选 ",
        episode_ids=(public_episode_id, public_episode_id),
        description="人工选择",
        curator_name="Local editor",
        selection_basis="manual_editorial_v1",
        sort_order=2,
    )

    collections = store.editorial_collections(limit=8, episodes_per_collection=4)
    assert len(collections) == 1
    collection = collections[0]
    assert collection.id == "chinese_picks"
    assert collection.name == "华语精选"
    assert collection.description == "人工选择"
    assert collection.curator_name == "Local editor"
    assert collection.episode_count == 1
    assert [episode.id for episode in collection.episodes] == [public_episode_id]
    assert collection.episodes[0].processing_status == "CATALOGED"


def test_editorial_collection_rejects_non_public_episodes(tmp_path) -> None:
    database, public_episode_id, private_episode_id = _database(tmp_path)
    store = SQLiteDiscoveryStore(database)

    with pytest.raises(ValueError, match="not in the public corpus"):
        store.replace_editorial_collection(
            collection_id="invalid",
            name="Invalid",
            episode_ids=(public_episode_id, private_episode_id),
        )

    assert store.editorial_collections(limit=8, episodes_per_collection=4) == ()


def test_home_exposes_up_to_ten_editorial_collections(tmp_path) -> None:
    database, public_episode_id, _ = _database(tmp_path)
    store = SQLiteDiscoveryStore(database)
    for index in range(12):
        store.replace_editorial_collection(
            collection_id=f"topic-{index:02d}",
            name=f"Topic {index:02d}",
            episode_ids=(public_episode_id,),
            sort_order=index,
        )

    home = store.home()

    assert len(home.collections) == 10
    assert [collection.id for collection in home.collections] == [
        f"topic-{index:02d}" for index in range(10)
    ]
