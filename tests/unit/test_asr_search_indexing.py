from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from podcast_news_lab.asr import runner
from podcast_news_lab.asr.contracts import ASRProviderError, ASRRequestOutcome
from podcast_news_lab.asr.elevenlabs import ElevenLabsASRAdapter
from podcast_news_lab.asr.local_adapter import LocalASRAdapter
from podcast_news_lab.config import AppConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.schemas import (
    AudioProbe,
    EpisodeRecord,
    PodcastRecord,
    TranscriptResult,
    TranscriptSegment,
)


class FakeBackend:
    name = "fake-asr"
    model = "fake-model"

    def transcribe(self, audio_path, language, initial_prompt):  # noqa: ANN001, ANN201
        assert audio_path.is_file()
        assert language == "zh"
        assert initial_prompt
        segment = TranscriptSegment(
            start_seconds=0.0,
            end_seconds=8.0,
            text="国际足联计划讨论世界杯商业权益。",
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


def _setup_transcription(tmp_path, monkeypatch):  # noqa: ANN001, ANN202
    data_root = tmp_path / "data"
    database = Database(data_root / "library.sqlite3")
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
                episode_key="episode-one",
                title="世界杯商业权益",
                published_at=datetime.now(UTC),
                enclosure_url="https://example.com/one.mp3",
                rss_item_hash="hash-one",
            )
        ],
    )[0]
    audio_path = data_root / "audio" / "one.mp3"
    audio_path.parent.mkdir(parents=True)
    audio_path.write_bytes(b"fake-audio")
    database.upsert_artifact(episode_id, "audio", audio_path, "succeeded")
    row = database.pending_transcription_rows(episode_ids=[episode_id])[0]
    config = AppConfig(
        storage=StorageConfig(root=data_root, database=database.path),
    )
    monkeypatch.setattr(
        runner,
        "probe_audio",
        lambda path: AudioProbe(
            path=path,
            duration_seconds=12.0,
            size_bytes=path.stat().st_size,
        ),
    )
    return database, episode_id, row, config


def test_transcription_indexes_corrected_chunks_without_overwriting_raw(
    tmp_path, monkeypatch
) -> None:
    database, episode_id, row, config = _setup_transcription(tmp_path, monkeypatch)

    runner.transcribe_row(row, database, config, LocalASRAdapter(FakeBackend()))

    with database.connect() as connection:
        layers = connection.execute(
            """
            SELECT source_layer, index_version, text
            FROM transcript_chunks WHERE episode_id=? ORDER BY source_layer
            """,
            (episode_id,),
        ).fetchall()
        artifacts = connection.execute(
            "SELECT kind, path, status FROM artifacts WHERE episode_id=? ORDER BY kind",
            (episode_id,),
        ).fetchall()
    assert {row["source_layer"] for row in layers} == {"raw", "corrected"}
    corrected = next(row for row in layers if row["source_layer"] == "corrected")
    assert corrected["index_version"] == "corrected-window-v1"
    assert "国际足联" in corrected["text"]
    by_kind = {artifact["kind"]: artifact for artifact in artifacts}
    assert by_kind["transcript_canonical"]["status"] == "succeeded"
    canonical = json.loads(
        Path(by_kind["transcript_canonical"]["path"]).read_text(encoding="utf-8")
    )
    assert canonical["transcript"]["provider"] == "local"
    assert canonical["transcript"]["text"] == "国际足联计划讨论世界杯商业权益。"
    assert len(canonical["job_identity"]["job_id"]) == 64


def test_provider_response_is_persisted_separately_from_canonical_and_legacy_raw(
    tmp_path,
    monkeypatch,
) -> None:
    database, episode_id, row, config = _setup_transcription(tmp_path, monkeypatch)
    provider_payload = {
        "language_code": "zh",
        "model_id": "scribe_v2",
        "text": "国际足联计划讨论世界杯商业权益。",
        "transcription_id": "fixture-runner-response",
        "words": [
            {
                "confidence": 0.99,
                "end": 8.0,
                "speaker_id": "speaker_0",
                "start": 0.0,
                "text": "国际足联计划讨论世界杯商业权益。",
                "type": "word",
            }
        ],
    }
    raw_provider_body = json.dumps(provider_payload, ensure_ascii=False).encode()
    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200,
                content=raw_provider_body,
                headers={"Content-Type": "application/json"},
                request=request,
            )
        ),
    )

    runner.transcribe_row(row, database, config, adapter)

    with database.connect() as connection:
        artifacts = connection.execute(
            "SELECT kind, path, sha256, status FROM artifacts WHERE episode_id=?",
            (episode_id,),
        ).fetchall()
    by_kind = {artifact["kind"]: artifact for artifact in artifacts}
    provider_raw_path = Path(by_kind["transcript_provider_raw"]["path"])
    canonical_path = Path(by_kind["transcript_canonical"]["path"])
    legacy_raw_path = Path(by_kind["transcript_raw"]["path"])

    assert by_kind["transcript_provider_raw"]["status"] == "succeeded"
    assert provider_raw_path.read_bytes() == raw_provider_body
    assert provider_raw_path != canonical_path != legacy_raw_path
    assert json.loads(canonical_path.read_text())["transcript"]["request_id"] == (
        "fixture-runner-response"
    )
    legacy_raw = json.loads(legacy_raw_path.read_text())
    assert legacy_raw["provider_response_artifact"]["kind"] == "transcript_provider_raw"
    assert (
        legacy_raw["provider_response_artifact"]["sha256"]
        == (by_kind["transcript_provider_raw"]["sha256"])
    )
    assert "fixture-secret" not in canonical_path.read_text()
    assert "fixture-secret" not in legacy_raw_path.read_text()


def test_unknown_provider_outcome_cannot_create_success_artifacts(tmp_path, monkeypatch) -> None:
    database, episode_id, row, config = _setup_transcription(tmp_path, monkeypatch)

    def truncated_response(request: httpx.Request) -> httpx.Response:
        raise httpx.RemoteProtocolError("fixture response truncated", request=request)

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(truncated_response),
    )

    with pytest.raises(ASRProviderError) as captured:
        runner.transcribe_row(row, database, config, adapter)

    assert captured.value.request_outcome == ASRRequestOutcome.UNKNOWN
    with database.connect() as connection:
        artifacts = connection.execute(
            "SELECT kind, path, status FROM artifacts WHERE episode_id=?",
            (episode_id,),
        ).fetchall()
        chunks = connection.execute(
            "SELECT COUNT(*) FROM transcript_chunks WHERE episode_id=?",
            (episode_id,),
        ).fetchone()[0]
    transcription_artifacts = [
        artifact for artifact in artifacts if artifact["kind"].startswith("transcript_")
    ]
    assert {artifact["status"] for artifact in transcription_artifacts} == {"failed"}
    assert all(not Path(artifact["path"]).exists() for artifact in transcription_artifacts)
    assert chunks == 0
