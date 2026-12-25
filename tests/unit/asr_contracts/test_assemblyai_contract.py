from __future__ import annotations

import json

import httpx
import pytest

from podcast_news_lab.asr.assemblyai import (
    AssemblyAIASRAdapter,
    normalize_assemblyai_transcript,
)
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderPort,
    ASRProviderResponsePort,
    ASRRequestOutcome,
)

from .support import FIXTURES, request


def test_assemblyai_fixture_preserves_speakers_and_millisecond_timestamps(
    tmp_path,
) -> None:
    raw = json.loads((FIXTURES / "assemblyai_universal_3_5_pro.json").read_text())

    transcript = normalize_assemblyai_transcript(raw, request(tmp_path))

    assert transcript.provider == "assemblyai"
    assert transcript.model == "universal-3-5-pro"
    assert transcript.request_id == "fixture-assemblyai-001"
    assert transcript.language == "zh"
    assert [segment.speaker for segment in transcript.segments] == ["A", "B"]
    assert transcript.words[0].start_seconds == 0.2
    assert transcript.words[1].end_seconds == 4.6
    assert transcript.capabilities.speaker_diarization is True
    assert transcript.capabilities.word_timestamps is True
    assert transcript.capabilities.segment_timestamps is True


def test_assemblyai_http_adapter_uploads_submits_and_polls_one_transcript(
    tmp_path,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    raw = (FIXTURES / "assemblyai_universal_3_5_pro.json").read_bytes()
    calls: list[tuple[str, str]] = []

    def handler(http_request: httpx.Request) -> httpx.Response:
        calls.append((http_request.method, str(http_request.url)))
        assert http_request.headers["authorization"] == "fixture-secret"
        if http_request.url.path == "/v2/upload":
            assert http_request.method == "POST"
            assert http_request.headers["Content-Type"] == "application/octet-stream"
            assert http_request.headers["Content-Length"] == "18"
            assert "transfer-encoding" not in http_request.headers
            assert http_request.read() == b"safe-audio-fixture"
            return httpx.Response(
                200,
                json={"upload_url": "https://cdn.assemblyai.test/safe-audio"},
                request=http_request,
            )
        if http_request.url.path == "/v2/transcript":
            assert http_request.method == "POST"
            body = json.loads(http_request.read())
            assert body == {
                "audio_url": "https://cdn.assemblyai.test/safe-audio",
                "speech_models": ["universal-3-5-pro"],
                "language_detection": True,
                "speaker_labels": True,
            }
            assert b"fixture-secret" not in http_request.read()
            return httpx.Response(
                200,
                json={"id": "fixture-assemblyai-001", "status": "queued"},
                request=http_request,
            )
        assert http_request.method == "GET"
        assert http_request.url.path == "/v2/transcript/fixture-assemblyai-001"
        return httpx.Response(
            200,
            content=raw,
            headers={"Content-Type": "application/json"},
            request=http_request,
        )

    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        poll_interval_seconds=0,
        transport=httpx.MockTransport(handler),
    )

    assert isinstance(adapter, ASRProviderPort)
    assert isinstance(adapter, ASRProviderResponsePort)
    response = adapter.transcribe_with_response(transcript_request)

    assert calls == [
        ("POST", "https://api.assemblyai.com/v2/upload"),
        ("POST", "https://api.assemblyai.com/v2/transcript"),
        ("GET", "https://api.assemblyai.com/v2/transcript/fixture-assemblyai-001"),
    ]
    assert response.raw_body == raw
    assert response.transcript.request_id == "fixture-assemblyai-001"


def test_assemblyai_polls_wait_minutes_for_a_large_completed_transcript(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    raw = (FIXTURES / "assemblyai_universal_3_5_pro.json").read_bytes()
    poll_timeouts = []

    def handler(http_request: httpx.Request) -> httpx.Response:
        if http_request.url.path == "/v2/upload":
            upload = {"upload_url": "https://cdn.test/a"}
            return httpx.Response(200, json=upload, request=http_request)
        if http_request.url.path == "/v2/transcript":
            return httpx.Response(200, json={"id": "t1", "status": "queued"}, request=http_request)
        poll_timeouts.append(http_request.extensions["timeout"])
        return httpx.Response(200, content=raw, request=http_request)

    adapter = AssemblyAIASRAdapter(
        "fixture-secret", poll_interval_seconds=0, transport=httpx.MockTransport(handler)
    )
    adapter.transcribe_with_response(transcript_request)
    # Production saw 60-97 s for a status answer behind a pool gateway; 60 s failed the run.
    assert poll_timeouts and poll_timeouts[0]["read"] >= 300


def test_assemblyai_adapter_context_closes_owned_http_client(tmp_path) -> None:
    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(lambda request: httpx.Response(500, request=request)),
    )

    assert adapter._client.is_closed is False
    with adapter as managed:
        assert managed is adapter
    assert adapter._client.is_closed is True
    adapter.close()
    assert adapter._client.is_closed is True


def test_assemblyai_public_source_url_skips_upload_and_submits_directly(tmp_path) -> None:
    transcript_request = request(
        tmp_path,
        source_url="https://media.example.test/public-episode.m4a?token=opaque",
    )
    raw = (FIXTURES / "assemblyai_universal_3_5_pro.json").read_bytes()
    calls: list[str] = []

    def handler(http_request: httpx.Request) -> httpx.Response:
        calls.append(http_request.url.path)
        assert http_request.headers["authorization"] == "fixture-secret"
        if http_request.url.path == "/v2/transcript":
            body = json.loads(http_request.read())
            assert body == {
                "audio_url": "https://media.example.test/public-episode.m4a?token=opaque",
                "speech_models": ["universal-3-5-pro"],
                "language_detection": True,
                "speaker_labels": True,
            }
            return httpx.Response(
                200,
                json={"id": "fixture-assemblyai-001", "status": "queued"},
                request=http_request,
            )
        assert http_request.method == "GET"
        assert http_request.url.path == "/v2/transcript/fixture-assemblyai-001"
        return httpx.Response(
            200,
            content=raw,
            headers={"Content-Type": "application/json"},
            request=http_request,
        )

    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        poll_interval_seconds=0,
        transport=httpx.MockTransport(handler),
    )

    response = adapter.transcribe_with_response(transcript_request)

    assert calls == ["/v2/transcript", "/v2/transcript/fixture-assemblyai-001"]
    assert response.transcript.request_id == "fixture-assemblyai-001"


@pytest.mark.parametrize(
    ("failure_stage", "status", "category", "outcome", "safe_to_failover"),
    [
        ("upload", 401, ASRErrorCategory.AUTHENTICATION, ASRRequestOutcome.REJECTED, True),
        ("upload", 500, ASRErrorCategory.PROVIDER_FAILURE, ASRRequestOutcome.UNKNOWN, False),
        ("submit", 429, ASRErrorCategory.RATE_LIMITED, ASRRequestOutcome.REJECTED, True),
        ("poll", 500, ASRErrorCategory.PROVIDER_FAILURE, ASRRequestOutcome.ACCEPTED, False),
    ],
)
def test_assemblyai_stage_errors_never_resubmit_an_accepted_transcript(
    tmp_path,
    failure_stage,
    status,
    category,
    outcome,
    safe_to_failover,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    call_paths: list[str] = []

    def handler(http_request: httpx.Request) -> httpx.Response:
        call_paths.append(http_request.url.path)
        if http_request.url.path == "/v2/upload":
            if failure_stage == "upload":
                return httpx.Response(status, json={"error": "fixture"}, request=http_request)
            return httpx.Response(
                200,
                json={"upload_url": "https://cdn.assemblyai.test/safe-audio"},
                request=http_request,
            )
        if http_request.url.path == "/v2/transcript":
            if failure_stage == "submit":
                return httpx.Response(
                    status,
                    json={"error": "fixture"},
                    headers={"Retry-After": "37"},
                    request=http_request,
                )
            return httpx.Response(
                200,
                json={"id": "fixture-assemblyai-001", "status": "queued"},
                request=http_request,
            )
        return httpx.Response(status, json={"error": "fixture"}, request=http_request)

    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        poll_interval_seconds=0,
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.category == category
    assert captured.value.request_outcome == outcome
    assert captured.value.safe_to_failover is safe_to_failover
    assert call_paths.count("/v2/transcript") <= 1


def test_assemblyai_partial_upload_is_not_recorded_as_complete(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"x" * 200_000)
    calls = 0

    class PartialUploadTransport(httpx.BaseTransport):
        def handle_request(self, http_request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            for chunk in http_request.stream:
                if chunk:
                    break
            raise httpx.WriteError("fixture partial upload failure", request=http_request)

    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        transport=PartialUploadTransport(),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    error = captured.value
    assert calls == 1
    assert error.request_outcome is ASRRequestOutcome.UNKNOWN
    assert error.category is ASRErrorCategory.TRANSIENT
    assert error.upload_bytes_read is not None
    assert error.upload_bytes_total == 200_000
    assert error.upload_bytes_read < error.upload_bytes_total
    assert error.audio_upload_completed is False
    assert "WriteError" in str(error)
    assert f"upload read {error.upload_bytes_read}/200000 bytes" in str(error)


def test_assemblyai_full_upload_transport_failure_preserves_safe_diagnostics(
    tmp_path,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    call_paths: list[str] = []

    def handler(http_request: httpx.Request) -> httpx.Response:
        call_paths.append(http_request.url.path)
        http_request.read()
        raise httpx.RemoteProtocolError(
            "response failed at https://private.example/audio using fixture-secret",
            request=http_request,
        )

    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    error = captured.value
    message = str(error)
    assert call_paths == ["/v2/upload"]
    assert error.request_outcome is ASRRequestOutcome.UNKNOWN
    assert error.upload_bytes_read == 18
    assert error.upload_bytes_total == 18
    assert error.audio_upload_completed is True
    assert "RemoteProtocolError" in message
    assert "[redacted-url]" in message
    assert "private.example" not in message
    assert "fixture-secret" not in message
    assert "upload read 18/18 bytes" in message
    assert len(message) <= 320


def test_assemblyai_connect_failure_is_not_submitted_or_retried(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    calls = 0

    class ConnectFailureTransport(httpx.BaseTransport):
        def handle_request(self, http_request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            raise httpx.ConnectError("fixture connect failure", request=http_request)

    adapter = AssemblyAIASRAdapter(
        "fixture-secret",
        transport=ConnectFailureTransport(),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    error = captured.value
    assert calls == 1
    assert error.request_outcome is ASRRequestOutcome.NOT_SUBMITTED
    assert error.upload_bytes_read == 0
    assert error.upload_bytes_total == 18
    assert error.audio_upload_completed is False
    assert "ConnectError" in str(error)
