from __future__ import annotations

import logging
import subprocess

import httpx
import respx

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.config import AppConfig, DownloadConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.pipelines.public_corpus import PublicCorpusPolicy, ingest_public_corpus
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment
from podcast_news_lab.search.contracts import RetrievalMode, RetrievalQuery
from podcast_news_lab.search.pipeline import HybridRetrievalPipeline
from podcast_news_lab.search.sqlite_store import SQLiteSearchStore


class FakeBackend(ASRBackend):
    name = "fake-public-asr"
    model = "fake-public-model"

    def transcribe(self, audio_path, language, initial_prompt):  # noqa: ANN001, ANN201
        assert audio_path.is_file()
        assert language == "zh"
        assert initial_prompt
        segment = TranscriptSegment(
            start_seconds=0,
            end_seconds=1,
            text="星河电台解释了月球种子计划的公开实验结果。",
            confidence=0.99,
        )
        return TranscriptResult(
            text=segment.text,
            language="zh",
            segments=[segment],
            backend=self.name,
            model=self.model,
            timestamp_origin="model_segment",
        )


def _audio_bytes(tmp_path) -> bytes:
    path = tmp_path / "fixture.mp3"
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:duration=2",
            str(path),
        ],
        check=True,
    )
    return path.read_bytes()


def _feed() -> bytes:
    return b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Public Search Fixture</title>
<item><title>Moon Seed Experiment</title><guid>moon-seed-one</guid>
<pubDate>Fri, 14 Aug 2026 08:00:00 +0800</pubDate>
<enclosure url="https://public.example/one.mp3" type="audio/mpeg"/>
</item></channel></rss>"""


@respx.mock
def test_public_feed_advances_to_searchable_discover_evidence(tmp_path) -> None:
    respx.get("https://public.example/feed.xml").mock(
        return_value=httpx.Response(200, content=_feed())
    )
    respx.get("https://public.example/one.mp3").mock(
        return_value=httpx.Response(200, content=_audio_bytes(tmp_path))
    )
    data_root = tmp_path / "data"
    database = Database(data_root / "library.sqlite3")
    database.migrate()
    config = AppConfig(
        download=DownloadConfig(attempts=1, minimum_free_gib=0),
        storage=StorageConfig(root=data_root, database=database.path),
    )

    outcome = ingest_public_corpus(
        "https://public.example/feed.xml",
        metadata_limit=1,
        process_limit=1,
        config=config,
        database=database,
        logger=logging.getLogger("public-corpus-test"),
        backend=FakeBackend(),
    )

    episode = outcome.episodes[0]
    assert episode.status == "SEARCHABLE"
    assert episode.error is None
    with database.connect() as connection:
        job = connection.execute(
            "SELECT status, stage, attempt FROM processing_jobs WHERE id=?",
            (episode.job_id,),
        ).fetchone()
        layers = connection.execute(
            "SELECT source_layer FROM transcript_chunks WHERE episode_id=?",
            (episode.episode_id,),
        ).fetchall()
    assert tuple(job) == ("SUCCEEDED", "INDEX", 1)
    assert {row["source_layer"] for row in layers} == {"raw", "corrected"}

    store = SQLiteSearchStore(database)
    result = HybridRetrievalPipeline(
        lexical_retriever=store,
        audit_store=store,
    ).retrieve(
        RetrievalQuery(
            text="月球种子计划有什么实验结果？",
            corpus_slug="public",
            mode=RetrievalMode.DISCOVER,
        )
    )
    assert result.sources
    assert {source.episode_id for source in result.sources} == {episode.episode_id}
    assert all(source.source_layer == "corrected" for source in result.sources)


@respx.mock
def test_public_episode_download_failure_is_recoverable(tmp_path) -> None:
    respx.get("https://public.example/feed.xml").mock(
        return_value=httpx.Response(200, content=_feed())
    )
    audio = _audio_bytes(tmp_path)
    attempts = 0

    def audio_response(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(503, request=request)
        return httpx.Response(200, content=audio, request=request)

    respx.get("https://public.example/one.mp3").mock(side_effect=audio_response)
    data_root = tmp_path / "data"
    database = Database(data_root / "library.sqlite3")
    database.migrate()
    config = AppConfig(
        download=DownloadConfig(attempts=1, minimum_free_gib=0),
        storage=StorageConfig(root=data_root, database=database.path),
    )
    options = {
        "url": "https://public.example/feed.xml",
        "metadata_limit": 1,
        "process_limit": 1,
        "config": config,
        "database": database,
        "logger": logging.getLogger("public-corpus-retry-test"),
        "backend": FakeBackend(),
        "policy": PublicCorpusPolicy(retry_delay_seconds=0),
    }

    failed = ingest_public_corpus(**options)
    recovered = ingest_public_corpus(**options)

    assert failed.episodes[0].status == "RETRY_WAIT"
    assert failed.episodes[0].error
    assert recovered.episodes[0].status == "SEARCHABLE"
    assert recovered.episodes[0].job_id == failed.episodes[0].job_id
    with database.connect() as connection:
        job = connection.execute(
            "SELECT status, attempt, error_message FROM processing_jobs WHERE id=?",
            (recovered.episodes[0].job_id,),
        ).fetchone()
    assert tuple(job) == ("SUCCEEDED", 2, None)
