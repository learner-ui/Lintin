from __future__ import annotations

import json
from pathlib import Path

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.detail_service import EpisodeNotFoundError
from podcast_news_lab.episodes.persistence import (
    ArtifactFileNotFound,
    CorrectedTranscriptNotFound,
    EpisodePersistence,
)


def test_podcast_format_hint_uses_only_successful_production_plans(tmp_path: Path):
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    _seed_episode(database, tmp_path / "data", "transcripts/1.corrected.md")
    persistence = EpisodePersistence(database, tmp_path / "data")
    assert persistence.podcast_editorial_hint(1) is None
    with database.connect() as connection:
        for run_id, task, status, fmt in (
            ("1", "knowledge.plan", "SUCCEEDED", "news_digest"),
            ("2", "benchmark.knowledge.plan", "SUCCEEDED", "interview"),
            ("3", "knowledge.plan", "FAILED", "narrative"),
        ):
            connection.execute(
                """INSERT INTO ai_runs
                (id,task,episode_id,input_sha256,provider_name,base_url,api_mode,model,
                 reasoning_effort,prompt_version,status,started_at,output_json)
                VALUES (?, ?, 1, 'sha', 'fixture', 'http://localhost', 'chat_completions',
                        'fixture', 'default', 'fixture', ?, ?, ?)""",
                (run_id, task, status, run_id,
                 json.dumps({"editorial_profile": {"format": fmt, "reason": "全文判断"}})),
            )
    assert persistence.podcast_editorial_hint(1)["format"] == "news_digest"
    assert persistence.podcast_editorial_hint(2) is None


def _seed_episode(database: Database, data_root: Path, stored_path: str) -> None:
    data_root.joinpath("transcripts").mkdir(parents=True, exist_ok=True)
    with database.connect() as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, author, description, image_url, feed_url, resolved_at
            ) VALUES (1, '播客', '作者', '', NULL, 'https://example.com/feed.xml', 'now')
            """
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (1, 1, 'episode-1', '单集', '2026-08-30', '', 60,
                      'https://example.com/audio.mp3', 'hash', 'now', 'now')
            """
        )
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'transcript_corrected', ?, 'succeeded', 'now')
            """,
            (stored_path,),
        )


def test_episode_persistence_rebases_stale_artifact_inside_managed_root(
    tmp_path: Path,
) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    data_root = tmp_path / "data"
    corrected = data_root / "transcripts" / "1.corrected.md"
    corrected.parent.mkdir(parents=True)
    corrected.write_text("# 单集\n", encoding="utf-8")
    _seed_episode(database, data_root, "/old-machine/data/transcripts/1.corrected.md")

    persistence = EpisodePersistence(database, data_root)

    assert persistence.episode_row(1)["podcast_title"] == "播客"
    assert persistence.raw_corrected_path(1) == corrected.resolve()
    assert persistence.detail_corrected_path(1) == corrected.resolve()


def test_episode_persistence_rejects_unmanaged_existing_artifact(tmp_path: Path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    data_root = tmp_path / "data"
    outside = tmp_path / "outside.md"
    outside.write_text("secret", encoding="utf-8")
    _seed_episode(database, data_root, str(outside))

    persistence = EpisodePersistence(database, data_root)

    with pytest.raises(CorrectedTranscriptNotFound):
        persistence.corrected_path(1)
    with pytest.raises(ArtifactFileNotFound):
        persistence.artifact_file({"path": str(outside)}, "transcripts/fallback.md")


def test_episode_persistence_distinguishes_missing_episode(tmp_path: Path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    persistence = EpisodePersistence(database, tmp_path / "data")

    with pytest.raises(EpisodeNotFoundError):
        persistence.episode_row(999)


def test_episode_persistence_returns_segments_in_playback_order(tmp_path: Path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    data_root = tmp_path / "data"
    _seed_episode(database, data_root, "transcripts/1.corrected.md")
    with database.connect() as connection:
        connection.executemany(
            """
            INSERT INTO segments(
                id, episode_id, start_seconds, end_seconds, speaker, text, confidence
            ) VALUES (?, 1, ?, ?, ?, ?, ?)
            """,
            [
                (3, 10.0, 12.0, "B", "third", 0.8),
                (1, 10.0, 11.0, "A", "first at the same time", 0.9),
                (2, 2.0, 4.0, None, "first in playback", 0.7),
            ],
        )

    persistence = EpisodePersistence(database, data_root)

    assert [item["id"] for item in persistence.transcript_segments(1)] == [2, 1, 3]
    assert persistence.transcript_segments(1)[1]["text"] == "first at the same time"
