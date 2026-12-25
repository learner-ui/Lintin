from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.persistence import EpisodePersistence

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from restore_episode_knowledge import restore_knowledge  # noqa: E402


@pytest.fixture
def restore_database(tmp_path):
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    with database.connect() as connection:
        connection.execute(
            """INSERT INTO podcasts(id,title,author,description,feed_url,resolved_at)
            VALUES (1,'Podcast','Host','','https://example.test/feed','now')"""
        )
        connection.execute(
            """INSERT INTO episodes(id,podcast_id,episode_key,title,published_at,
            description,enclosure_url,rss_item_hash,created_at,updated_at)
            VALUES(1,1,'one','Episode','2026-09-13','','https://example.test/audio',
            'sha','now','now')"""
        )
        for run_id, date in [("old", "2026-01-01"), ("current", "2026-02-01")]:
            connection.execute(
                """INSERT INTO ai_runs(id,task,episode_id,input_sha256,provider_name,
                base_url,api_mode,model,reasoning_effort,prompt_version,status,
                started_at,output_json,citations_json)
                VALUES(?,'knowledge',1,'source','fixture','http://localhost',
                'chat_completions','fixture','default','original-v1','SUCCEEDED',?,?,'[]')""",
                (run_id, date, json.dumps({"summary": run_id, "takeaways": [run_id]})),
            )
    return database, tmp_path


def test_restore_is_dry_run_by_default_and_republishes_exact_old_output(restore_database):
    database, root = restore_database
    persistence = EpisodePersistence(database, root)
    kwargs = dict(episode_id=1, run_id="old", expected_current_run_id="current")
    before = persistence.latest_ai_output(1, "knowledge")
    preview = restore_knowledge(database, root, **kwargs)
    assert preview["provider_called"] is False
    assert persistence.latest_ai_output(1, "knowledge") == before
    assert not (root / "ai").exists()
    restored = restore_knowledge(database, root, **kwargs, apply=True)
    latest = persistence.latest_ai_output(1, "knowledge")
    assert latest["run_id"] == restored["run_id"]
    assert latest["output"] == {"summary": "old", "takeaways": ["old"]}
    assert latest["prompt_version"] == "original-v1"
    with database.connect() as connection:
        assert connection.execute("SELECT count(*) FROM ai_runs").fetchone()[0] == 3
        current_status = connection.execute(
            "SELECT status FROM ai_runs WHERE id='current'"
        ).fetchone()[0]
        assert current_status == "SUCCEEDED"
    artifact = json.loads(next((root / "ai/1").glob("*.json")).read_text())
    assert artifact["local_restore"]["restore_from_run_id"] == "old"
    assert artifact["usage"] is None


@pytest.mark.parametrize("change", ["wrong_episode", "stale_current", "failed_source", "running"])
def test_restore_rejects_ineligible_source_or_changed_state(restore_database, change):
    database, root = restore_database
    kwargs = dict(episode_id=1, run_id="old", expected_current_run_id="current")
    if change == "wrong_episode":
        kwargs["episode_id"] = 2
    elif change == "stale_current":
        kwargs["expected_current_run_id"] = "different"
    else:
        with database.connect() as connection:
            if change == "failed_source":
                connection.execute("UPDATE ai_runs SET status='FAILED' WHERE id='old'")
            else:
                connection.execute(
                    "UPDATE ai_runs SET task='knowledge.edit',status='RUNNING' WHERE id='current'"
                )
                kwargs["expected_current_run_id"] = "old"
    with pytest.raises(ValueError):
        restore_knowledge(database, root, **kwargs, apply=True)
    assert not (root / "ai").exists()


def test_restore_keeps_managed_paths(restore_database):
    database, root = restore_database
    with pytest.raises(ValueError, match="inside data root"):
        restore_knowledge(database, root / "other", episode_id=1,
                          run_id="old", expected_current_run_id="current", apply=True)
