import sqlite3
from datetime import UTC, datetime

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.library.youtube_catalog_repair import YouTubeCatalogRepair
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def seeded(tmp_path):
    db = Database(tmp_path / "db.sqlite3")
    db.migrate()
    stamp = datetime.now(UTC)
    pid = db.upsert_podcast(
        PodcastRecord(title="Channel", feed_url="https://youtube.com/@test", resolved_at=stamp)
    )
    ep = EpisodeRecord(
        title="Channel - Shorts",
        episode_key="youtube:UC" + "a" * 22,
        published_at=stamp,
        enclosure_url="https://youtube.com/watch?v=UC" + "a" * 22,
        enclosure_type="video/youtube",
        rss_item_hash="original",
    )
    bad = db.upsert_episodes(pid, [ep])[0]
    good = db.upsert_episodes(
        pid, [ep.model_copy(update={"episode_key": "youtube:abcdefghijk", "title": "A real video"})]
    )[0]
    with db.transaction() as c:
        c.execute(
            "INSERT INTO user_episode_state(user_id, episode_id,updated_at) VALUES (1, ?,?)",
            (bad, stamp.isoformat()),
        )
    return db, bad, good


def test_quarantine_and_restore_are_lossless(tmp_path):
    db, bad, good = seeded(tmp_path)
    repair = YouTubeCatalogRepair(db)

    def snapshot():
        with db.connect() as c:
            return {
                t: [tuple(r) for r in c.execute(f"SELECT * FROM {t} ORDER BY 1")]
                for t in (
                    "episodes",
                    "user_episode_state",
                    "episode_import_metadata",
                    "corpus_episode_memberships",
                )
            }

    before = snapshot()
    assert repair.audit() == [{"episode_id": bad, "title": "Channel - Shorts", "blocker": None}]
    repair.quarantine([bad])
    with db.connect() as c:
        assert c.execute("SELECT id FROM episodes").fetchone()[0] == good
        assert c.execute("SELECT COUNT(*) FROM youtube_catalog_quarantine").fetchone()[0] == 1
    repair.restore(bad)
    assert snapshot() == before


@pytest.mark.parametrize(
    "activity", ["starred", "completed", "queued", "is_read", "play_position_seconds"]
)
def test_user_work_blocks_quarantine(tmp_path, activity):
    db, bad, _ = seeded(tmp_path)
    with db.transaction() as c:
        c.execute(f"UPDATE user_episode_state SET {activity}=1 WHERE episode_id=?", (bad,))
    with pytest.raises(ValueError, match="user activity"):
        YouTubeCatalogRepair(db).quarantine([bad])
    with db.connect() as c:
        assert c.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 2
        assert c.execute("SELECT COUNT(*) FROM youtube_catalog_quarantine").fetchone()[0] == 0


def test_unknown_associations_and_real_videos_are_protected(tmp_path):
    db, bad, good = seeded(tmp_path)
    repair = YouTubeCatalogRepair(db)
    with pytest.raises(ValueError, match="Not a proven"):
        repair.quarantine([bad, good])
    with db.transaction() as c:
        c.execute("CREATE TABLE future_notes(episode_id INTEGER, body TEXT)")
        c.execute("INSERT INTO future_notes VALUES (?, 'real note')", (bad,))
    with pytest.raises(ValueError, match="protected association"):
        repair.quarantine([bad])
    with db.connect() as c:
        assert c.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 2


def test_restore_conflict_never_overwrites_new_content(tmp_path):
    db, bad, good = seeded(tmp_path)
    repair = YouTubeCatalogRepair(db)
    repair.quarantine([bad])
    with db.transaction() as c:
        record = dict(c.execute("SELECT * FROM episodes WHERE id=?", (good,)).fetchone())
        record.update(id=bad, episode_key="youtube:replacement")
        c.execute(
            f"INSERT INTO episodes ({','.join(record)}) VALUES ({','.join('?' for _ in record)})",
            tuple(record.values()),
        )
    with pytest.raises(sqlite3.IntegrityError):
        repair.restore(bad)
    with db.connect() as c:
        assert (
            c.execute("SELECT title FROM episodes WHERE id=?", (bad,)).fetchone()[0]
            == "A real video"
        )
        assert c.execute("SELECT restored_at FROM youtube_catalog_quarantine").fetchone()[0] is None
