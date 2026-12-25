from __future__ import annotations

from datetime import UTC, datetime

from podcast_news_lab.db import Database
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord, TranscriptSegment
from podcast_news_lab.search.contracts import RetrievalMode, RetrievalQuery
from podcast_news_lab.search.indexing import (
    CORRECTED_INDEX_VERSION,
    build_corrected_chunks,
    sync_corrected_transcript_chunks,
)
from podcast_news_lab.search.sqlite_store import SQLiteSearchStore


def test_build_corrected_chunks_is_stable_and_respects_speaker_boundaries() -> None:
    sentences = [
        {
            "kind": "sentence",
            "text": "甲" * 100 + "。",
            "start_seconds": 0.0,
            "end_seconds": 20.0,
            "speaker": "主持人",
        },
        {
            "kind": "sentence",
            "text": "乙" * 100 + "。",
            "start_seconds": 20.0,
            "end_seconds": 40.0,
            "speaker": "主持人",
        },
        {
            "kind": "sentence",
            "text": "丙" * 80 + "。",
            "start_seconds": 40.0,
            "end_seconds": 55.0,
            "speaker": "嘉宾",
        },
    ]

    first = build_corrected_chunks(sentences, min_chars=180, max_chars=520)
    second = build_corrected_chunks(sentences, min_chars=180, max_chars=520)

    assert first == second
    assert [chunk.position for chunk in first] == [0, 1]
    assert first[0].speaker == "主持人"
    assert first[1].speaker == "嘉宾"
    assert first[0].end_seconds == first[1].start_seconds
    assert all(len(chunk.content_fingerprint) == 64 for chunk in first)


def test_sync_corrected_chunks_preserves_raw_and_makes_corrected_primary(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="测试播客",
            feed_url="https://example.com/feed.xml",
            resolved_at=datetime.now(UTC),
        )
    )
    episode_id = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                guid=None,
                episode_key="episode-one",
                title="世界杯商业权益",
                published_at=datetime.now(UTC),
                enclosure_url="https://example.com/one.mp3",
                rss_item_hash="hash-one",
            )
        ],
    )[0]
    database.replace_segments(
        episode_id,
        [
            TranscriptSegment(
                start_seconds=10.0,
                end_seconds=20.0,
                text="国际足联计划重新讨论世界杯商业权益安排。",
                confidence=0.99,
            ),
            TranscriptSegment(
                start_seconds=20.0,
                end_seconds=32.0,
                text="新的转播协议将影响多个地区。",
                confidence=0.99,
            ),
        ],
    )
    corrected_path = tmp_path / "data" / "transcripts" / f"{episode_id}.corrected.md"
    corrected_path.parent.mkdir(parents=True)
    corrected_path.write_text(
        "# 世界杯商业权益\n\n"
        "> version: corrected\n\n"
        "国际足联计划重新讨论世界杯商业权益安排。\n\n"
        "新的转播协议将影响多个地区。\n",
        encoding="utf-8",
    )
    database.upsert_artifact(
        episode_id,
        "transcript_corrected",
        corrected_path,
        "succeeded",
    )

    first = sync_corrected_transcript_chunks(database, tmp_path / "data")
    second = sync_corrected_transcript_chunks(database, tmp_path / "data")

    assert first[0].status == "INDEXED"
    assert second == first
    with database.connect() as connection:
        rows = connection.execute(
            """
            SELECT source_layer, index_version, content_fingerprint, text
            FROM transcript_chunks WHERE episode_id=?
            ORDER BY source_layer, position
            """,
            (episode_id,),
        ).fetchall()
    assert {row["source_layer"] for row in rows} == {"raw", "corrected"}
    corrected = [row for row in rows if row["source_layer"] == "corrected"]
    assert len(corrected) == first[0].chunk_count
    assert all(row["index_version"] == CORRECTED_INDEX_VERSION for row in corrected)
    assert all(row["content_fingerprint"] for row in corrected)

    result = SQLiteSearchStore(database).retrieve(
        RetrievalQuery(
            text="国际足联世界杯商业权益",
            corpus_slug="library",
            mode=RetrievalMode.LIBRARY,
            limit=5,
            candidate_limit=10,
        ),
        "国际足联世界杯商业权益",
    )

    assert result
    assert all(candidate.source_layer == "corrected" for candidate in result)
    assert "国际足联" in result[0].text


def test_missing_corrected_artifact_does_not_delete_existing_index(tmp_path) -> None:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="测试播客",
            feed_url="https://example.com/feed.xml",
            resolved_at=datetime.now(UTC),
        )
    )
    episode_id = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                guid=None,
                episode_key="episode-one",
                title="测试单集",
                published_at=datetime.now(UTC),
                enclosure_url="https://example.com/one.mp3",
                rss_item_hash="hash-one",
            )
        ],
    )[0]
    database.upsert_artifact(
        episode_id,
        "transcript_corrected",
        tmp_path / "missing.corrected.md",
        "succeeded",
    )
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO transcript_chunks(
                episode_id, position, start_seconds, end_seconds, text,
                source_layer, index_version, created_at, updated_at
            ) VALUES (?, 0, 0, 10, '保留的索引', 'corrected', ?, ?, ?)
            """,
            (
                episode_id,
                CORRECTED_INDEX_VERSION,
                datetime.now(UTC).isoformat(),
                datetime.now(UTC).isoformat(),
            ),
        )

    result = sync_corrected_transcript_chunks(database, tmp_path / "data")

    assert result[0].status == "SKIPPED"
    with database.connect() as connection:
        count = connection.execute(
            """
            SELECT COUNT(*) FROM transcript_chunks
            WHERE episode_id=? AND source_layer='corrected'
            """,
            (episode_id,),
        ).fetchone()[0]
    assert count == 1
