import sqlite3
from pathlib import Path

import pytest

from podcast_news_lab.db import Database
from scripts.deployment.export_beta_demo import export_demo


def test_export_copies_only_selected_content_and_no_personal_state(tmp_path: Path):
    source = tmp_path / "personal" / "library.sqlite3"
    database = Database(source)
    database.migrate()
    media = source.parent / "audio" / "selected.m4a"
    media.parent.mkdir()
    media.write_bytes(b"selected-content")
    with database.transaction() as c:
        c.execute(
            "INSERT INTO podcasts(id,title,feed_url,resolved_at) VALUES(1,'Approved','https://example.org/rss','now')"
        )
        for episode_id in (1, 2):
            c.execute(
                "INSERT INTO episodes(id,podcast_id,guid,episode_key,title,published_at,"
                "enclosure_url,rss_item_hash,created_at,updated_at) "
                "VALUES(?,1,?,?,?,'now','https://example.org/audio','hash','now','now')",
                (episode_id, str(episode_id), str(episode_id), str(episode_id)),
            )
        c.execute(
            "INSERT INTO artifacts(episode_id,kind,path,status,created_at) "
            "VALUES(1,'audio',?,'succeeded','now')",
            (str(media),),
        )
        c.execute(
            "INSERT INTO user_episode_state(user_id,episode_id,starred,updated_at) "
            "VALUES(1,1,1,'now')"
        )
        c.execute(
            "INSERT INTO segments(episode_id,start_seconds,end_seconds,text) "
            "VALUES(1,0,1,'Selected transcript')"
        )
    target = tmp_path / "export"
    result = export_demo(source, target, [1], Path("/srv/lintin/shared/beta-data"))
    assert len(result["files"]) == 1
    assert (target / "audio/selected.m4a").read_bytes() == b"selected-content"
    with sqlite3.connect(target / "beta.sqlite3") as c:
        assert c.execute("SELECT id FROM episodes").fetchall() == [(1,)]
        assert c.execute(
            "SELECT episode_id,starred,queued,play_position_seconds,in_inbox "
            "FROM user_episode_state"
        ).fetchall() == [(1, 0, 0, 0, 1)]
        assert c.execute("SELECT count(*) FROM ai_providers").fetchone()[0] == 0
        assert c.execute("SELECT path FROM artifacts").fetchone()[0].startswith("/srv/lintin/")
    with pytest.raises(ValueError):
        export_demo(source, target, [1], Path("/srv/lintin/shared/beta-data"))
    with database.connect() as c:
        assert c.execute("SELECT count(*) FROM episodes").fetchone()[0] == 2


def test_export_refuses_unapproved_count(tmp_path: Path):
    source = tmp_path / "library.sqlite3"
    source.touch()
    with pytest.raises(ValueError):
        export_demo(source, tmp_path / "export", [1, 2, 3], Path("/srv/demo"))
