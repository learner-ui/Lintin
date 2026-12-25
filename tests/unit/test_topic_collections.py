from __future__ import annotations

from datetime import UTC, datetime, timedelta

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.discovery.topic_collections import (
    TopicBrief,
    curate_topic_collections,
    rank_topic_candidates,
    select_diverse_candidates,
)
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def _episode(key: str, title: str, published_at: datetime) -> EpisodeRecord:
    return EpisodeRecord(
        episode_key=key,
        title=title,
        published_at=published_at,
        description=f"{title} 的详细讨论",
        enclosure_url=f"https://example.com/{key}.mp3",
        rss_item_hash=key,
    )


def test_topic_curation_is_fresh_diverse_auditable_and_dry_runnable(tmp_path) -> None:
    database = Database(tmp_path / "topics.sqlite3")
    database.migrate()
    now = datetime(2026, 8, 22, tzinfo=UTC)
    episode_ids: list[int] = []
    for podcast_index in range(3):
        podcast_id = database.upsert_podcast(
            PodcastRecord(
                title=f"Source {podcast_index}",
                feed_url=f"https://example.com/{podcast_index}.xml",
                resolved_at=now,
            )
        )
        titles = (
            [f"AI agent workflow {podcast_index}-a", f"AI agent workflow {podcast_index}-b"]
            if podcast_index < 2
            else ["Unrelated episode"]
        )
        episode_ids.extend(
            database.upsert_episodes(
                podcast_id,
                [
                    _episode(
                        f"{podcast_index}-{position}",
                        title,
                        now - timedelta(days=position + podcast_index),
                    )
                    for position, title in enumerate(titles)
                ],
                corpus_slug="public",
                discovery_source="apple-search",
                processing_policy="metadata_only",
            )
        )
    database.upsert_episode_import_metadata(
        episode_ids[0],
        source_type="youtube",
        source_url="https://youtube.com/watch?v=example",
    )
    brief = TopicBrief(
        id="ai-agents",
        name="AI Agents",
        description="Cross-source agent discussions",
        keywords=("AI agent",),
        sort_order=1,
        window_days=90,
        min_episodes=4,
        min_podcasts=2,
        max_per_podcast=2,
        limit=4,
    )

    ranked = rank_topic_candidates(database, brief, now=now)
    selected = select_diverse_candidates(ranked, brief)
    assert len(selected) == 4
    assert len({item.podcast_id for item in selected}) == 2
    assert (
        max(
            sum(item.podcast_id == podcast_id for item in selected)
            for podcast_id in {item.podcast_id for item in selected}
        )
        == 2
    )

    preview = curate_topic_collections(database, (brief,), now=now, dry_run=True)
    assert preview[0].status == "ready"
    assert (
        SQLiteDiscoveryStore(database).editorial_collections(
            limit=10,
            episodes_per_collection=10,
        )
        == ()
    )

    SQLiteDiscoveryStore(database).replace_editorial_collection(
        collection_id="business-growth",
        name="Broad legacy category",
        episode_ids=(episode_ids[0],),
        selection_basis="manual_editorial_v1",
    )

    outcome = curate_topic_collections(
        database,
        (brief,),
        now=now,
        retire_collection_ids=("business-growth",),
    )
    assert outcome[0].podcast_count == 2
    assert set(outcome[0].source_types) == {"youtube", "apple-search"}
    collection = SQLiteDiscoveryStore(database).editorial_collection(collection_id="ai-agents")
    assert collection is not None
    assert collection.selection_basis == "metadata_topic_editorial_v3"
    assert len(collection.episodes) == 4
    assert {episode.source_provider for episode in collection.episodes} == {
        "youtube",
        "apple-search",
    }
    with database.connect() as connection:
        legacy_published = connection.execute(
            "SELECT is_published FROM discovery_collections WHERE id='business-growth'"
        ).fetchone()["is_published"]
    assert legacy_published == 0


def test_aliases_dates_context_duplicates_manual_and_unchanged_publication(tmp_path):
    from dataclasses import replace

    database = Database(tmp_path / "quality.sqlite3")
    database.migrate()
    now = datetime(2026, 9, 18, tzinfo=UTC)
    pid = database.upsert_podcast(
        PodcastRecord(title="Show", feed_url="https://example.com/q", resolved_at=now)
    )
    ids = database.upsert_episodes(
        pid,
        [
            _episode("one", "Nvidia jobs", now),
            _episode("two", "NVIDIA JOBS!", now),
            _episode("future", "Nvidia jobs future", now + timedelta(days=1)),
            _episode("old", "Nvidia jobs old", now - timedelta(days=400)),
            _episode("unrelated", "Other jobs", now),
        ],
        corpus_slug="public",
        discovery_source="rss",
        processing_policy="metadata_only",
    )
    brief = TopicBrief(
        "quality", "Quality", "Relevant interviews", ("Nvidia", "NVIDIA"), 0, 90, 1, 1, 2, 4
    )
    ranked = rank_topic_candidates(database, brief, now=now)
    assert {c.episode_id for c in ranked} == set(ids[:2])
    assert all(c.score == 13 for c in ranked)  # one title + one description + freshness
    assert len(select_diverse_candidates(ranked, brief)) == 1
    assert (
        rank_topic_candidates(database, replace(brief, required_keywords=("education",)), now=now)
        == ()
    )
    curate_topic_collections(database, (brief,), now=now)
    with database.connect() as conn:
        before = tuple(
            conn.execute("SELECT * FROM discovery_collections WHERE id='quality'").fetchone()
        )
    curate_topic_collections(database, (brief,), now=now)
    with database.connect() as conn:
        assert (
            tuple(conn.execute("SELECT * FROM discovery_collections WHERE id='quality'").fetchone())
            == before
        )
        conn.execute("UPDATE episodes SET published_at='malformed' WHERE id=?", (ids[0],))
    assert len(rank_topic_candidates(database, brief, now=now)) == 1
    store = SQLiteDiscoveryStore(database)
    store.replace_editorial_collection(
        collection_id="quality", name="Human picks", episode_ids=(ids[0],)
    )
    outcome = curate_topic_collections(database, (brief,), now=now)
    assert outcome[0].status == "manual_preserved"
    assert store.editorial_collection(collection_id="quality").name == "Human picks"


def test_description_only_topic_mentions_are_not_editorial_evidence(tmp_path):
    database = Database(tmp_path / "mentions.sqlite3")
    database.migrate()
    now = datetime(2026, 9, 18, tzinfo=UTC)
    pid = database.upsert_podcast(
        PodcastRecord(title="News", feed_url="https://example.com/news", resolved_at=now)
    )
    item = _episode("unrelated", "Bottled water brands and gyms", now)
    item.description = "Other news: robots and DeepSeek. Subscribe to our newsletter."
    database.upsert_episodes(pid, [item], corpus_slug="public", processing_policy="metadata_only")
    brief = TopicBrief(
        "tech", "Tech", "Technology discussions", ("robots", "DeepSeek"), 0, 180, 1, 1, 2, 4
    )
    assert rank_topic_candidates(database, brief, now=now) == ()
