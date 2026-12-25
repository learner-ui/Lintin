from __future__ import annotations

import hashlib
import json
import math
import sqlite3
import struct
import wave
from concurrent.futures import Future
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderResponse,
    ASRRequestOutcome,
    CanonicalSegment,
    CanonicalTranscript,
    CanonicalWord,
)
from podcast_news_lab.db import Database
from podcast_news_lab.download.manager import DownloadManager
from podcast_news_lab.transcript_publication import TranscriptPublicationStore
from podcast_news_lab.web_api import create_app


class FakeEpisodeAdapter:
    provider = "elevenlabs"
    model = "scribe_v2"
    capabilities = ASRCapabilities(
        speaker_diarization=True,
        word_timestamps=True,
        segment_timestamps=True,
    )
    identity_options = {
        "diarize": True,
        "timestamps_granularity": "word",
    }

    def __init__(
        self,
        error: ASRProviderError | None = None,
        *,
        timestamp_overflow: bool = False,
    ) -> None:
        self.error = error
        self.timestamp_overflow = timestamp_overflow
        self.calls = 0
        self.close_calls = 0
        self.last_request = None
        self.last_audio_bytes = None

    def close(self) -> None:
        self.close_calls += 1

    def transcribe(self, request):  # noqa: ANN001, ANN201
        return self.transcribe_with_response(request).transcript

    def transcribe_with_response(self, request):  # noqa: ANN001, ANN201
        self.calls += 1
        self.last_request = request
        self.last_audio_bytes = request.audio_path.read_bytes()
        if self.error is not None:
            raise self.error
        end_seconds = (
            request.audio_duration_seconds + 20
            if self.timestamp_overflow
            else min(0.8, request.audio_duration_seconds)
        )
        transcript = CanonicalTranscript(
            provider=self.provider,
            model=self.model,
            request_id="episode-fixture-request",
            audio_sha256=request.audio_sha256,
            audio_duration_seconds=request.audio_duration_seconds,
            language="zho",
            text="这是隔离测试中的播客。逐字稿。",
            segments=[
                CanonicalSegment(
                    start_seconds=0,
                    end_seconds=end_seconds,
                    text="这是隔离测试中的播客。逐字稿。",
                    speaker="speaker_0",
                )
            ],
            words=[
                CanonicalWord(
                    text="这是隔离测试中的播客",
                    start_seconds=0,
                    end_seconds=min(0.35, end_seconds),
                    speaker="speaker_0",
                ),
                CanonicalWord(
                    text="。",
                    start_seconds=min(0.35, end_seconds),
                    end_seconds=min(0.36, end_seconds),
                    speaker="speaker_0",
                    kind="punctuation",
                ),
                CanonicalWord(
                    text="逐字稿",
                    start_seconds=min(0.5, end_seconds),
                    end_seconds=min(0.7, end_seconds),
                    speaker="speaker_1",
                ),
                CanonicalWord(
                    text="。",
                    start_seconds=min(0.7, end_seconds),
                    end_seconds=end_seconds,
                    speaker="speaker_1",
                    kind="punctuation",
                ),
            ],
            capabilities=self.capabilities,
            timestamp_origin="provider_word",
        )
        return ASRProviderResponse(
            transcript=transcript,
            raw_body=b'{"fixture":"episode-processing"}',
            media_type="application/json",
        )


def _write_wav(path: Path) -> None:
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16_000)
        output.writeframes(
            b"".join(
                struct.pack("<h", round(3000 * math.sin(2 * math.pi * 440 * i / 16_000)))
                for i in range(16_000)
            )
        )


def episode_client(
    tmp_path: Path,
    adapter: FakeEpisodeAdapter,
    *,
    provider_type: str = "elevenlabs",
    secret_store: MemorySecretStore | None = None,
    ai_transport: httpx.BaseTransport | None = None,
    asr_episode_submit=None,
) -> tuple[TestClient, Path, int, int]:
    database_path = tmp_path / "library.sqlite3"
    data_root = tmp_path / "data"
    audio_path = data_root / "audio" / "episode.wav"
    audio_path.parent.mkdir(parents=True)
    _write_wav(audio_path)
    database = Database(database_path)
    app = create_app(
        database_path=database_path,
        data_root=data_root,
        # Keep this fixture isolated from the host Keychain.  The tests pass
        # credentials through MemorySecretStore when they need them; the
        # default must never invoke a real macOS secret backend.
        secret_store=secret_store or MemorySecretStore(),
        asr_secret_store=MemorySecretStore(),
        ai_transport=ai_transport,
        asr_episode_adapter_factory=lambda _profile, _credential, _config: adapter,
        asr_episode_submit=(
            asr_episode_submit if asr_episode_submit is not None else (lambda task: task())
        ),
    )
    with database.connect() as connection:
        podcast_id = int(
            connection.execute(
                """
                INSERT INTO podcasts(title, feed_url, resolved_at)
                VALUES ('隔离播客', 'https://example.test/feed.xml', CURRENT_TIMESTAMP)
                RETURNING id
                """
            ).fetchone()[0]
        )
        episode_id = int(
            connection.execute(
                """
                INSERT INTO episodes(
                    podcast_id, guid, episode_key, title, published_at, description,
                    enclosure_url, enclosure_type, rss_item_hash, created_at, updated_at
                ) VALUES (?, 'episode-guid', 'episode-key', '逐集确认测试', CURRENT_TIMESTAMP,
                          '只使用测试媒体', 'https://example.test/episode.wav', 'audio/wav',
                          'episode-fixture-hash', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                RETURNING id
                """,
                (podcast_id,),
            ).fetchone()[0]
        )
    audio_sha256 = hashlib.sha256(audio_path.read_bytes()).hexdigest()
    database.upsert_artifact(
        episode_id,
        "audio",
        audio_path,
        "succeeded",
        sha256=audio_sha256,
        size_bytes=audio_path.stat().st_size,
        model_or_tool_version="test-fixture",
    )
    client = TestClient(app)
    profile = next(
        item
        for item in client.get("/api/asr/providers").json()
        if item["provider_type"] == provider_type
    )
    profile_id = int(profile["id"])
    assert (
        client.post(
            f"/api/asr/providers/{profile_id}/credentials",
            json={"label": "Fixture", "api_key": "fixture-only-key", "enabled": True},
        ).status_code
        == 201
    )
    assert (
        client.put(
            f"/api/asr/providers/{profile_id}",
            json={
                "display_name": profile["display_name"],
                "base_url": profile["base_url"],
                "selected_model": profile["selected_model"],
                "enabled": True,
                "active_for_tasks": ["episode_processing"],
            },
        ).status_code
        == 200
    )
    return client, database_path, episode_id, profile_id


def process_payload(profile_id: int, confirmation_id: str, *, confirmed: bool = True) -> dict:
    return {
        "mode": "draft",
        "include_ai": False,
        "provider_id": None,
        "asr_profile_id": profile_id,
        "confirm_asr": confirmed,
        "confirmation_id": confirmation_id,
    }


def test_confirmation_is_required_and_profile_enablement_never_auto_processes(
    tmp_path: Path,
) -> None:
    adapter = FakeEpisodeAdapter()
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)

    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert (
            connection.execute("SELECT COUNT(*) FROM user_episode_processing_requests").fetchone()[
                0
            ]
            == 0
        )
    rejected = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-not-confirmed-01", confirmed=False),
    )

    assert rejected.status_code == 400
    assert adapter.calls == 0
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert (
            connection.execute("SELECT COUNT(*) FROM user_episode_processing_requests").fetchone()[
                0
            ]
            == 0
        )


@pytest.mark.parametrize("free_gib, expected_streams", [(4.6, 0), (6, 1)])
def test_insufficient_processing_space_is_reported_and_refunded(
    tmp_path: Path,
    monkeypatch,
    free_gib: float,
    expected_streams: int,
) -> None:
    adapter = FakeEpisodeAdapter()
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)
    # Force the real audio-preparation/download boundary, without provider traffic.
    (tmp_path / "data/audio/episode.wav").unlink()
    monkeypatch.setattr(
        "podcast_news_lab.download.manager.shutil.disk_usage",
        lambda _path: SimpleNamespace(free=int(free_gib * 1024**3)),
    )
    streams = []

    def stream(manager, _url, _path):
        streams.append(True)
        # A response's declared size may exhaust the reserve after initial admission.
        manager._check_space(2 * 1024**3)

    monkeypatch.setattr(DownloadManager, "_stream_download", stream)
    before = client.get("/api/user/credits").json()["credits"]["balance"]
    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-no-storage-01"),
    )
    assert response.status_code == 507
    assert "服务器处理空间暂时不足" in response.json()["detail"]
    assert "不会扣除积分" in response.json()["detail"]
    assert "GiB" not in response.text
    assert client.get("/api/user/credits").json()["credits"]["balance"] == before
    assert len(streams) == expected_streams, "capacity failures must not retry downloads"
    assert adapter.calls == 0
    database = Database(database_path)
    assert database.artifact(episode_id, "audio")["status"] == "failed"
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0


def test_process_rejects_a_profile_not_assigned_in_developer(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter()
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)
    profile = client.get(f"/api/asr/providers/{profile_id}").json()
    assert (
        client.put(
            f"/api/asr/providers/{profile_id}",
            json={
                "display_name": profile["display_name"],
                "base_url": profile["base_url"],
                "selected_model": profile["selected_model"],
                "enabled": True,
                "active_for_tasks": [],
            },
        ).status_code
        == 200
    )

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-unassigned-profile-01"),
    )

    assert response.status_code == 409
    assert "not assigned" in response.json()["detail"]
    assert adapter.calls == 0
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0


def test_full_pipeline_rejects_a_noncurrent_llm_without_calling_asr(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter()
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)
    active = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Active fixture",
            "base_url": "https://active.example/v1",
            "api_mode": "responses",
            "model": "active-model",
            "reasoning_effort": "default",
            "enabled": True,
            "api_key": "active-fixture-key",
        },
    )
    assert active.status_code == 200
    alternate = client.post(
        "/api/ai/providers",
        json={
            "provider_name": "Alternate fixture",
            "base_url": "https://alternate.example/v1",
            "api_mode": "responses",
            "model": "alternate-model",
            "reasoning_effort": "default",
            "enabled": True,
            "api_key": "alternate-fixture-key",
            "is_active": False,
        },
    )
    assert alternate.status_code == 200
    payload = process_payload(profile_id, "episode-noncurrent-llm-01")
    payload.update({"include_ai": True, "provider_id": alternate.json()["id"]})

    response = client.post(f"/api/episodes/{episode_id}/process", json=payload)

    assert response.status_code == 409
    assert "current Developer profile" in response.json()["detail"]
    assert adapter.calls == 0
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0


def test_confirmed_episode_creates_audited_identity_and_publishes_once(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter()
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)
    payload = process_payload(profile_id, "episode-confirmed-success-01")

    response = client.post(f"/api/episodes/{episode_id}/process", json=payload)
    repeated = client.post(f"/api/episodes/{episode_id}/process", json=payload)

    assert response.status_code == 200
    assert response.json()["status"] == "SUCCEEDED"
    assert response.json()["episode_id"] == episode_id
    assert response.json()["provider_type"] == "elevenlabs"
    assert response.json()["model"] == "scribe_v2"
    assert len(response.json()["audio_sha256"]) == 64
    assert len(response.json()["config_sha256"]) == 64
    assert repeated.json()["deduplicated"] is True
    assert repeated.json()["id"] == response.json()["id"]
    assert adapter.calls == 1
    assert adapter.close_calls == 1
    assert adapter.last_request.source_url == "https://example.test/episode.wav"

    with sqlite3.connect(database_path) as connection:
        connection.row_factory = sqlite3.Row
        run = connection.execute("SELECT * FROM asr_runs").fetchone()
        job = connection.execute("SELECT * FROM processing_jobs").fetchone()
        artifacts = connection.execute(
            """
            SELECT kind, path, status FROM artifacts
            WHERE episode_id=? AND kind LIKE 'transcript_%'
            """,
            (episode_id,),
        ).fetchall()
        segments = connection.execute(
            "SELECT speaker, text FROM segments WHERE episode_id=?",
            (episode_id,),
        ).fetchall()
        chunks = connection.execute(
            "SELECT source_layer, text FROM transcript_chunks WHERE episode_id=?",
            (episode_id,),
        ).fetchall()
        user_request = connection.execute(
            "SELECT * FROM user_episode_processing_requests WHERE episode_id=?",
            (episode_id,),
        ).fetchone()
    assert run["purpose"] == "EPISODE_TRANSCRIPTION"
    assert run["episode_id"] == episode_id
    assert job["kind"] == "ASR_EPISODE_TRANSCRIPTION"
    assert job["episode_id"] == episode_id
    assert job["status"] == "SUCCEEDED"
    assert artifacts and {item["status"] for item in artifacts} == {"succeeded"}
    assert all(str(run["id"]) in item["path"] for item in artifacts)
    assert segments[0]["speaker"] == "speaker_0"
    assert [item["speaker"] for item in segments] == ["speaker_0", "speaker_1"]
    assert {item["source_layer"] for item in chunks} == {"raw", "corrected"}
    assert user_request is not None
    assert user_request["asr_run_id"] == run["id"]
    assert user_request["actor_scope"] == "local_user"
    assert user_request["mode"] == "draft"
    assert user_request["include_ai"] == 0


def test_confirmed_episode_ai_pipeline_cleans_transcript_before_knowledge(
    tmp_path: Path,
) -> None:
    requests: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        instructions = str(payload.get("instructions") or "")
        if "忠实校订器" in instructions:
            input_text = str(payload["input"])
            start = input_text.index("<transcript_segments>") + len("<transcript_segments>\n")
            end = input_text.index("\n</transcript_segments>")
            source = json.loads(input_text[start:end])
            output = {
                "segments": [
                    {
                        "segment_id": item["segment_id"],
                        "corrected_text": item["candidate_text"],
                        "decision": "unchanged",
                        "changes": [],
                    }
                    for item in source
                ]
            }
        else:
            output = {
                "summary": "逐字稿校订完成后生成的测试摘要。",
                "takeaways": [],
                "outline": [],
                "mindmap": {"name": "测试主题", "children": []},
                "keywords": [],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
        return httpx.Response(200, json={"id": "pipeline-ai", "output_text": json.dumps(output)})

    adapter = FakeEpisodeAdapter()
    client, database_path, episode_id, profile_id = episode_client(
        tmp_path,
        adapter,
        secret_store=MemorySecretStore("llm-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
            "api_key": "llm-key",
        },
    )
    assert configured.status_code == 200
    provider_id = client.get("/api/ai/providers").json()[0]["id"]
    payload = process_payload(profile_id, "episode-ai-cleanup-pipeline-01")
    payload.update({"include_ai": True, "provider_id": provider_id})

    response = client.post(f"/api/episodes/{episode_id}/process", json=payload)

    assert response.status_code == 200
    assert response.json()["status"] == "SUCCEEDED"
    assert len(requests) == 2
    assert "忠实校订器" in str(requests[0]["instructions"])
    assert "播客知识编辑" in str(requests[1]["instructions"])
    with sqlite3.connect(database_path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM artifacts WHERE episode_id=? "
                "AND kind='transcript_corrected_ai'",
                (episode_id,),
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM ai_runs WHERE episode_id=? AND task='transcript.cleanup' "
                "AND status='SUCCEEDED'",
                (episode_id,),
            ).fetchone()[0]
            == 1
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM ai_runs WHERE episode_id=? AND task='knowledge' "
                "AND status='SUCCEEDED'",
                (episode_id,),
            ).fetchone()[0]
            == 1
        )
    serialized = json.dumps(response.json(), ensure_ascii=False)
    assert "fixture-only-key" not in serialized

    audit = client.get(f"/api/episodes/{episode_id}/asr-runs")
    assert audit.status_code == 200
    assert len(audit.json()) == 1
    public_run = audit.json()[0]
    assert public_run["id"] == response.json()["id"]
    assert public_run["episode_id"] == episode_id
    assert public_run["purpose"] == "EPISODE_TRANSCRIPTION"
    assert public_run["provider_profile_name"] == "ElevenLabs"
    assert public_run["provider_type"] == "elevenlabs"
    assert public_run["model"] == "scribe_v2"
    assert public_run["status"] == "SUCCEEDED"
    assert public_run["request_outcome"] == "accepted"
    assert public_run["processing_status"] == "SUCCEEDED"
    assert public_run["network_request_performed"] is True
    assert public_run["audio_uploaded"] is False
    assert "provider_request_id_sha256" not in public_run
    assert "confirmation_id" not in public_run
    assert "credential_id" not in public_run
    assert "fixture-only-key" not in audit.text

    detail = client.get(f"/api/episodes/{episode_id}")
    assert detail.status_code == 200
    assert [item["text"] for item in detail.json()["sentences"]] == [
        "这是隔离测试中的播客。",
        "逐字稿。",
    ]
    assert [item["start_seconds"] for item in detail.json()["sentences"]] == [0.0, 0.5]


@pytest.mark.parametrize(
    ("provider_type", "adapter_provider", "adapter_model"),
    [
        ("elevenlabs", "elevenlabs", "scribe_v2"),
        ("assemblyai", "assemblyai", "universal-3-5-pro"),
    ],
)
def test_external_youtube_episode_uploads_complete_prepared_audio_and_auto_detects_language(
    tmp_path: Path,
    monkeypatch,
    provider_type: str,
    adapter_provider: str,
    adapter_model: str,
) -> None:
    adapter = FakeEpisodeAdapter()
    adapter.provider = adapter_provider
    adapter.model = adapter_model
    client, database_path, episode_id, profile_id = episode_client(
        tmp_path,
        adapter,
        provider_type=provider_type,
    )
    prepared_paths: list[Path] = []

    @contextmanager
    def fake_prepare(source: Path, staging_root: Path):
        staging_root.mkdir(parents=True, exist_ok=True)
        target = staging_root / "full-audio.opus"
        target.write_bytes(source.read_bytes())
        prepared_paths.append(target)
        try:
            yield target
        finally:
            target.unlink(missing_ok=True)

    monkeypatch.setattr(
        "podcast_news_lab.asr.episode_processing.prepare_full_audio_upload",
        fake_prepare,
    )
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            UPDATE episodes
            SET enclosure_url='https://www.youtube.com/watch?v=fixture-video',
                episode_url='https://youtu.be/fixture-video',
                enclosure_type='video/youtube'
            WHERE id=?
            """,
            (episode_id,),
        )

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-youtube-full-upload-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "SUCCEEDED"
    assert adapter.calls == 1
    assert adapter.last_request.source_url is None
    assert adapter.last_request.language is None
    assert adapter.last_request.audio_path.name == "full-audio.opus"
    assert adapter.last_audio_bytes is not None
    assert len(adapter.last_audio_bytes) > 32_000
    assert prepared_paths and not prepared_paths[0].exists()
    audit = client.get(f"/api/episodes/{episode_id}/asr-runs").json()[0]
    assert audit["requested_language"] is None
    assert audit["provider_type"] == provider_type
    assert audit["network_request_performed"] is True
    assert audit["audio_uploaded"] is True


def test_assemblyai_public_enclosure_uses_prepared_file_upload(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    adapter.provider = "assemblyai"
    adapter.model = "universal-3-5-pro"
    adapter.identity_options = {**adapter.identity_options, "file_upload": True}
    client, database_path, episode_id, profile_id = episode_client(
        tmp_path,
        adapter,
        provider_type="assemblyai",
    )
    prepared_paths: list[Path] = []

    @contextmanager
    def fake_prepare(source: Path, staging_root: Path):
        staging_root.mkdir(parents=True, exist_ok=True)
        target = staging_root / "full-audio.opus"
        target.write_bytes(source.read_bytes())
        prepared_paths.append(target)
        try:
            yield target
        finally:
            target.unlink(missing_ok=True)

    monkeypatch.setattr(
        "podcast_news_lab.asr.episode_processing.prepare_full_audio_upload",
        fake_prepare,
    )

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-assemblyai-public-enclosure-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "SUCCEEDED"
    assert adapter.calls == 1
    assert adapter.last_request.source_url == "https://example.test/episode.wav"
    assert adapter.last_request.audio_path.name == "full-audio.opus"
    assert prepared_paths and not prepared_paths[0].exists()
    audit = client.get(f"/api/episodes/{episode_id}/asr-runs").json()[0]
    assert audit["provider_type"] == "assemblyai"
    assert audit["network_request_performed"] is True
    assert audit["audio_uploaded"] is True


def test_assemblyai_public_enclosure_uses_source_url_without_preparing_upload(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()
    adapter.provider = "assemblyai"
    adapter.model = "universal-3-5-pro"
    adapter.identity_options = {
        **adapter.identity_options,
        "file_upload": True,
        "supports_source_url": True,
    }
    client, _database_path, episode_id, profile_id = episode_client(
        tmp_path,
        adapter,
        provider_type="assemblyai",
    )

    def unexpected_prepare(*_args, **_kwargs):  # noqa: ANN001, ANN002, ANN003
        raise AssertionError("public AssemblyAI source URLs must not be prepared for upload")

    monkeypatch.setattr(
        "podcast_news_lab.asr.episode_processing.prepare_full_audio_upload",
        unexpected_prepare,
    )

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-assemblyai-source-url-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "SUCCEEDED"
    assert adapter.calls == 1
    assert adapter.last_request.source_url == "https://example.test/episode.wav"
    assert adapter.last_request.audio_path.name == "episode.wav"
    audit = client.get(f"/api/episodes/{episode_id}/asr-runs").json()[0]
    assert audit["provider_type"] == "assemblyai"
    assert audit["network_request_performed"] is True
    assert audit["audio_uploaded"] is False


def test_episode_asr_run_history_rejects_unknown_episode(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter()
    client, _database_path, _episode_id, _profile_id = episode_client(tmp_path, adapter)

    response = client.get("/api/episodes/999999/asr-runs")

    assert response.status_code == 404
    assert response.json()["detail"] == "Episode not found"
    assert adapter.calls == 0


def test_episode_adapter_closes_when_worker_future_is_cancelled(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter()
    cancelled: Future[None] = Future()
    assert cancelled.cancel() is True
    client, database_path, episode_id, profile_id = episode_client(
        tmp_path,
        adapter,
        asr_episode_submit=lambda _task: cancelled,
    )

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-cancelled-before-worker-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "PENDING"
    assert adapter.calls == 0
    assert adapter.close_calls == 1
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 1


def test_episode_adapter_closes_when_worker_cannot_be_scheduled(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter()

    def reject_submit(_task):
        raise RuntimeError("fixture executor rejected")

    client, database_path, episode_id, profile_id = episode_client(
        tmp_path,
        adapter,
        asr_episode_submit=reject_submit,
    )

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-submit-rejected-01"),
    )

    assert response.status_code == 409
    assert "worker could not be scheduled" in response.json()["detail"]
    assert adapter.calls == 0
    assert adapter.close_calls == 1
    with sqlite3.connect(database_path) as connection:
        row = connection.execute("SELECT status FROM processing_jobs").fetchone()
        assert row[0] == "FAILED"


def test_unknown_provider_failure_keeps_only_failed_audit(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter(
        ASRProviderError(
            "fixture response truncated",
            category=ASRErrorCategory.PROVIDER_FAILURE,
            request_outcome=ASRRequestOutcome.UNKNOWN,
        )
    )
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-confirmed-unknown-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "STOPPED"
    assert response.json()["request_outcome"] == "unknown"
    assert response.json()["safe_to_failover"] is False
    assert adapter.calls == 1
    assert adapter.close_calls == 1
    with sqlite3.connect(database_path) as connection:
        transcript_artifacts = connection.execute(
            "SELECT COUNT(*) FROM artifacts WHERE episode_id=? AND kind LIKE 'transcript_%'",
            (episode_id,),
        ).fetchone()[0]
        segments = connection.execute(
            "SELECT COUNT(*) FROM segments WHERE episode_id=?", (episode_id,)
        ).fetchone()[0]
        chunks = connection.execute(
            "SELECT COUNT(*) FROM transcript_chunks WHERE episode_id=?", (episode_id,)
        ).fetchone()[0]
        job_status = connection.execute("SELECT status FROM processing_jobs").fetchone()[0]
    assert transcript_artifacts == 0
    assert segments == 0
    assert chunks == 0
    assert job_status == "FAILED"


def test_partial_provider_upload_is_not_recorded_as_complete(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter(
        ASRProviderError(
            "fixture partial provider upload",
            category=ASRErrorCategory.TRANSIENT,
            request_outcome=ASRRequestOutcome.UNKNOWN,
            upload_bytes_read=64 * 1024,
            upload_bytes_total=200_000,
        )
    )
    client, _database_path, episode_id, profile_id = episode_client(tmp_path, adapter)

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-confirmed-partial-upload-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "STOPPED"
    assert response.json()["request_outcome"] == "unknown"
    audit = client.get(f"/api/episodes/{episode_id}/asr-runs").json()[0]
    assert audit["network_request_performed"] is True
    assert audit["audio_uploaded"] is False
    assert adapter.close_calls == 1


def test_accepted_but_invalid_transcript_cannot_publish_ghost_records(tmp_path: Path) -> None:
    adapter = FakeEpisodeAdapter(timestamp_overflow=True)
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-confirmed-invalid-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "STOPPED"
    assert response.json()["request_outcome"] == "accepted"
    assert adapter.calls == 1
    with sqlite3.connect(database_path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM artifacts WHERE episode_id=? AND kind LIKE 'transcript_%'",
                (episode_id,),
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM segments WHERE episode_id=?", (episode_id,)
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM transcript_chunks WHERE episode_id=?", (episode_id,)
            ).fetchone()[0]
            == 0
        )


def test_index_publication_failure_rolls_back_files_and_database(
    tmp_path: Path,
    monkeypatch,
) -> None:
    adapter = FakeEpisodeAdapter()

    def fail_publication(*_args, **_kwargs):  # noqa: ANN002, ANN003, ANN202
        raise sqlite3.OperationalError("fixture corrected index failure")

    monkeypatch.setattr(TranscriptPublicationStore, "publish_transcription", fail_publication)
    client, database_path, episode_id, profile_id = episode_client(tmp_path, adapter)

    response = client.post(
        f"/api/episodes/{episode_id}/process",
        json=process_payload(profile_id, "episode-confirmed-index-fail-01"),
    )

    assert response.status_code == 200
    assert response.json()["status"] == "STOPPED"
    assert response.json()["request_outcome"] == "accepted"
    run_id = response.json()["id"]
    with sqlite3.connect(database_path) as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM artifacts WHERE episode_id=? AND kind LIKE 'transcript_%'",
                (episode_id,),
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM segments WHERE episode_id=?", (episode_id,)
            ).fetchone()[0]
            == 0
        )
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM transcript_chunks WHERE episode_id=?", (episode_id,)
            ).fetchone()[0]
            == 0
        )
    assert not list((tmp_path / "data" / "transcripts").glob(f"*.{run_id}.*"))
