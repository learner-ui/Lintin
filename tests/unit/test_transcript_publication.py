from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord, TranscriptSegment
from podcast_news_lab.transcript_publication import (
    PublishedArtifact,
    PublishedTranscriptChunk,
    TranscriptPublicationStore,
)


def episode_database(tmp_path: Path) -> tuple[Database, int]:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="Fixture Podcast",
            feed_url="https://example.test/feed.xml",
            resolved_at=datetime(2026, 8, 30, tzinfo=UTC),
        )
    )
    episode_id = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                guid="fixture-episode",
                episode_key="fixture-episode",
                title="Fixture Episode",
                published_at=datetime(2026, 8, 30, tzinfo=UTC),
                enclosure_url="https://example.test/audio.mp3",
                rss_item_hash="fixture-hash",
            )
        ],
    )[0]
    return database, episode_id


def chunk(*, position: int, text: str) -> PublishedTranscriptChunk:
    return PublishedTranscriptChunk(
        position=position,
        start_seconds=0.0,
        end_seconds=5.0,
        speaker="Speaker 1",
        text=text,
        content_fingerprint=f"fingerprint-{position}-{text}",
        index_version="corrected-window-v1",
    )


def test_transcript_publication_rolls_back_every_projection_on_chunk_conflict(
    tmp_path: Path,
) -> None:
    database, episode_id = episode_database(tmp_path)
    database.upsert_artifact(
        episode_id,
        "transcript_raw",
        tmp_path / "original.json",
        "succeeded",
        sha256="original-sha",
        size_bytes=10,
        model_or_tool_version="fixture:v1",
    )
    database.replace_segments(
        episode_id,
        [TranscriptSegment(start_seconds=0.0, end_seconds=4.0, text="original raw evidence")],
    )
    store = TranscriptPublicationStore(database)

    with pytest.raises(sqlite3.IntegrityError):
        store.publish_transcription(
            episode_id,
            artifacts=[
                PublishedArtifact(
                    kind="transcript_raw",
                    path=tmp_path / "replacement.json",
                    sha256="replacement-sha",
                    size_bytes=20,
                    model_or_tool_version="fixture:v2",
                )
            ],
            segments=[
                TranscriptSegment(
                    start_seconds=0.0,
                    end_seconds=5.0,
                    text="replacement raw evidence",
                )
            ],
            corrected_chunks=[
                chunk(position=0, text="first corrected chunk"),
                chunk(position=0, text="duplicate corrected chunk"),
            ],
        )

    with database.connect() as connection:
        artifact = connection.execute(
            "SELECT path, sha256 FROM artifacts WHERE episode_id=? AND kind='transcript_raw'",
            (episode_id,),
        ).fetchone()
        segments = connection.execute(
            "SELECT text FROM segments WHERE episode_id=? ORDER BY id",
            (episode_id,),
        ).fetchall()
        corrected_count = connection.execute(
            "SELECT COUNT(*) FROM transcript_chunks "
            "WHERE episode_id=? AND source_layer='corrected'",
            (episode_id,),
        ).fetchone()[0]

    assert dict(artifact) == {"path": str(tmp_path / "original.json"), "sha256": "original-sha"}
    assert [row["text"] for row in segments] == ["original raw evidence"]
    assert corrected_count == 0


def test_corrected_projection_preserves_raw_segments_and_chunks(tmp_path: Path) -> None:
    database, episode_id = episode_database(tmp_path)
    database.replace_segments(
        episode_id,
        [TranscriptSegment(start_seconds=0.0, end_seconds=4.0, text="immutable raw evidence")],
    )
    store = TranscriptPublicationStore(database)

    store.publish_corrected_projection(
        episode_id,
        artifact=PublishedArtifact(
            kind="transcript_corrected_ai",
            path=tmp_path / "corrected.md",
            sha256="corrected-sha",
            size_bytes=30,
            model_or_tool_version="cleanup:v1",
        ),
        corrected_chunks=[chunk(position=0, text="faithful corrected evidence")],
    )

    with database.connect() as connection:
        segments = connection.execute(
            "SELECT text FROM segments WHERE episode_id=? ORDER BY id",
            (episode_id,),
        ).fetchall()
        chunks = connection.execute(
            "SELECT source_layer, text FROM transcript_chunks "
            "WHERE episode_id=? ORDER BY source_layer",
            (episode_id,),
        ).fetchall()
        artifact = connection.execute(
            "SELECT kind, sha256 FROM artifacts WHERE episode_id=? "
            "AND kind='transcript_corrected_ai'",
            (episode_id,),
        ).fetchone()

    assert [row["text"] for row in segments] == ["immutable raw evidence"]
    assert {(row["source_layer"], row["text"]) for row in chunks} == {
        ("raw", "immutable raw evidence"),
        ("corrected", "faithful corrected evidence"),
    }
    assert dict(artifact) == {
        "kind": "transcript_corrected_ai",
        "sha256": "corrected-sha",
    }
