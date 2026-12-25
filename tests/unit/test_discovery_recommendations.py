from collections import Counter
from datetime import UTC, datetime

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.contracts import DiscoveryEpisode
from podcast_news_lab.discovery.query_store import SQLiteDiscoveryQueryStore
from podcast_news_lab.discovery.recommendation_store import DiscoveryRecommendationStore
from podcast_news_lab.discovery.recommendations import recommend
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def episode(i, category="technology"):
    return DiscoveryEpisode(
        i,
        i // 3,
        f"Episode {i}",
        "2026-09-17",
        None,
        60,
        f"Show {i // 3}",
        None,
        None,
        category,
        i,
        "METADATA_ONLY",
    )


def test_recommendation_excludes_seen_caps_shows_explores_and_stays_stable():
    pool = tuple(episode(i, "technology" if i < 40 else "culture") for i in range(1, 61))
    args = dict(affinity={"technology": 10}, excluded={1, 2, 3}, day="2026-09-18", limit=18)
    result = recommend(pool, **args)
    assert result == recommend(tuple(reversed(pool)), **args)
    assert len(result) == len({e.id for e in result}) == 18
    assert not {1, 2, 3}.intersection(e.id for e in result)
    assert max(Counter(e.podcast_id for e in result).values()) <= 2
    assert all(result[index].category == "culture" for index in (3, 7, 11, 15))
    assert recommend((), {}, limit=18) == ()
    assert recommend(pool, {}, limit=0) == ()
    assert recommend(pool, {}, day="2026-09-18") != recommend(pool, {}, day="2026-09-19")


def test_import_volume_is_not_interest_and_follow_outside_chart_is_recalled(tmp_path):
    db = Database(tmp_path / "signals.sqlite3")
    db.migrate()
    now = datetime(2026, 9, 17, tzinfo=UTC)
    pid = db.upsert_podcast(
        PodcastRecord(title="Followed show", feed_url="https://example.com/feed", resolved_at=now)
    )
    records = [
        EpisodeRecord(
            episode_key=str(i),
            title=f"Episode {i}",
            published_at=now,
            description="",
            enclosure_url=f"https://example.com/{i}.mp3",
            rss_item_hash=str(i),
        )
        for i in range(15)
    ]
    ids = db.upsert_episodes(pid, records, corpus_slug="public", processing_policy="metadata_only")
    signals = DiscoveryRecommendationStore(db)
    assert signals.signals(())[0] == {}
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO user_podcast_state(user_id, podcast_id,following,starred,updated_at) "
            "VALUES (1, ?,1,0,?)",
            (pid, now.isoformat()),
        )
        for eid in ids:
            conn.execute(
                "INSERT INTO user_episode_state"
                "(user_id,episode_id,play_position_seconds,updated_at) "
                "VALUES (1,?,120,?)",
                (eid, now.isoformat()),
            )
        conn.execute("UPDATE user_episode_state SET is_read=1 WHERE episode_id=?", (ids[0],))
    weights, _, excluded = signals.signals(())
    assert weights == {pid: 7}  # follow4 + playback capped3, never15 imported entries
    assert excluded == {ids[0]}
    result = SQLiteDiscoveryQueryStore(db).for_you(())
    assert len(result) == 2 and all(e.podcast_id == pid and e.id != ids[0] for e in result)
