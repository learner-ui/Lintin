from __future__ import annotations

import json

import httpx
import pytest
from pydantic import ValidationError

from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderPort,
    ASRProviderResponsePort,
    ASRRequestOutcome,
    build_asr_job_identity,
)
from podcast_news_lab.asr.elevenlabs import (
    ElevenLabsASRAdapter,
    normalize_elevenlabs_transcript,
)

from .support import FIXTURES, request


def test_elevenlabs_fixture_preserves_text_speakers_and_word_timestamps(tmp_path) -> None:
    raw = json.loads((FIXTURES / "elevenlabs_scribe_v2_multispeaker.json").read_text())

    transcript = normalize_elevenlabs_transcript(raw, request(tmp_path))

    assert transcript.provider == "elevenlabs"
    assert transcript.model == "scribe_v2"
    assert transcript.request_id == "fixture-elevenlabs-001"
    assert transcript.text == raw["text"]
    assert [segment.speaker for segment in transcript.segments] == [
        "speaker_0",
        "speaker_1",
    ]
    assert [segment.text for segment in transcript.segments] == [
        "欢迎来到星河电台。",
        "今天我们讨论月球种子实验。",
    ]
    assert transcript.words[2].start_seconds == 2.1
    assert transcript.capabilities.speaker_diarization is True
    assert transcript.capabilities.word_timestamps is True
    assert transcript.capabilities.segment_timestamps is True


def test_elevenlabs_http_adapter_sends_official_multipart_and_keeps_raw_separate(
    tmp_path,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    raw = (FIXTURES / "elevenlabs_scribe_v2_multispeaker.json").read_bytes()

    def handler(http_request: httpx.Request) -> httpx.Response:
        body = http_request.read()
        assert http_request.method == "POST"
        assert http_request.url == "https://api.elevenlabs.io/v1/speech-to-text"
        assert http_request.headers["xi-api-key"] == "fixture-secret"
        assert "multipart/form-data" in http_request.headers["Content-Type"]
        for expected in (
            b'name="model_id"',
            b"scribe_v2",
            b'name="diarize"',
            b'name="timestamps_granularity"',
            b"word",
            b'name="language_code"',
            b"zh",
            b'name="tag_audio_events"',
            b'name="use_multi_channel"',
            b'name="file"',
            b"safe-audio-fixture",
        ):
            assert expected in body
        assert b"fixture-secret" not in body
        return httpx.Response(
            200,
            content=raw,
            headers={"Content-Type": "application/json"},
            request=http_request,
        )

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    assert isinstance(adapter, ASRProviderPort)
    assert isinstance(adapter, ASRProviderResponsePort)
    response = adapter.transcribe_with_response(transcript_request)
    identity = build_asr_job_identity(
        transcript_request,
        provider=adapter.provider,
        model=adapter.model,
        provider_options=adapter.identity_options,
    )

    assert response.raw_body == raw
    assert response.media_type == "application/json"
    assert response.transcript.request_id == "fixture-elevenlabs-001"
    assert response.transcript.text == json.loads(raw)["text"]
    assert "fixture-secret" not in identity.model_dump_json()


def test_elevenlabs_adapter_context_closes_owned_http_client(tmp_path) -> None:
    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(lambda request: httpx.Response(500, request=request)),
    )

    assert adapter._client.is_closed is False
    with adapter as managed:
        assert managed is adapter
        assert adapter._client.is_closed is False
    assert adapter._client.is_closed is True

    # ``close`` is deliberately safe to call again when a service completion
    # callback races with the worker's own cleanup.
    adapter.close()
    assert adapter._client.is_closed is True


def test_elevenlabs_source_url_avoids_local_audio_upload(tmp_path) -> None:
    transcript_request = request(
        tmp_path,
        source_url="https://media.example.test/public-episode.m4a?token=opaque",
    )
    transcript_request.audio_path.write_bytes(b"must-not-be-uploaded")
    raw = (FIXTURES / "elevenlabs_scribe_v2_multispeaker.json").read_bytes()

    def handler(http_request: httpx.Request) -> httpx.Response:
        body = http_request.read()
        assert http_request.method == "POST"
        assert "multipart/form-data" in http_request.headers["Content-Type"]
        assert b'name="source_url"' in body
        assert b"https://media.example.test/public-episode.m4a?token=opaque" in body
        assert b'name="file"' not in body
        assert b"must-not-be-uploaded" not in body
        return httpx.Response(200, content=raw, request=http_request)

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    response = adapter.transcribe_with_response(transcript_request)

    assert response.transcript.request_id == "fixture-elevenlabs-001"


def test_elevenlabs_rejected_response_keeps_only_bounded_redacted_detail(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")

    def handler(http_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "detail": {
                    "type": "invalid_source_url",
                    "message": (
                        "Could not fetch https://www.youtube.com/watch?v=private-value "
                        "using credential fixture-secret"
                    ),
                    "request_id": "provider-request-abcdef",
                }
            },
            request=http_request,
        )

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe_with_response(transcript_request)

    message = str(captured.value)
    assert "HTTP 400" in message
    assert "invalid_source_url" in message
    assert "[redacted-url]" in message
    assert "request …abcdef" in message
    assert "youtube.com" not in message
    assert "private-value" not in message
    assert "fixture-secret" not in message
    assert captured.value.category is ASRErrorCategory.INVALID_REQUEST
    assert captured.value.request_outcome is ASRRequestOutcome.REJECTED
    assert captured.value.safe_to_failover is False


def test_elevenlabs_long_audio_uses_stt_endpoint_without_web_ui_quota_preflight(
    tmp_path,
) -> None:
    transcript_request = request(tmp_path).model_copy(
        update={"audio_duration_seconds": 4696.328707}
    )
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    calls: list[tuple[str, str]] = []
    raw = (FIXTURES / "elevenlabs_scribe_v2_multispeaker.json").read_bytes()

    def handler(http_request: httpx.Request) -> httpx.Response:
        calls.append((http_request.method, http_request.url.path))
        assert http_request.method == "POST"
        assert http_request.url.path == "/v1/speech-to-text"
        body = http_request.read()
        assert b'name="file"' in body
        assert b"safe-audio-fixture" in body
        return httpx.Response(
            200,
            content=raw,
            headers={"Content-Type": "application/json"},
            request=http_request,
        )

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    response = adapter.transcribe_with_response(transcript_request)

    assert calls == [("POST", "/v1/speech-to-text")]
    assert response.transcript.request_id == "fixture-elevenlabs-001"
    assert response.transcript.audio_duration_seconds == pytest.approx(4696.328707)


@pytest.mark.parametrize(
    "source_url",
    [
        "http://media.example.test/episode.m4a",
        "https://localhost/episode.m4a",
        "https://127.0.0.1/episode.m4a",
        "https://user:secret@media.example.test/episode.m4a",
    ],
)
def test_asr_source_url_rejects_nonpublic_or_credentialed_urls(tmp_path, source_url) -> None:
    with pytest.raises(ValidationError, match="public HTTPS URL|URL credentials"):
        request(tmp_path, source_url=source_url)


@pytest.mark.parametrize(
    ("status", "category", "outcome", "safe_to_failover"),
    [
        (401, ASRErrorCategory.AUTHENTICATION, ASRRequestOutcome.REJECTED, True),
        (429, ASRErrorCategory.RATE_LIMITED, ASRRequestOutcome.REJECTED, True),
        (422, ASRErrorCategory.INVALID_REQUEST, ASRRequestOutcome.REJECTED, False),
        (500, ASRErrorCategory.PROVIDER_FAILURE, ASRRequestOutcome.UNKNOWN, False),
    ],
)
def test_elevenlabs_http_errors_preserve_safe_request_outcome(
    tmp_path,
    status,
    category,
    outcome,
    safe_to_failover,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")

    def handler(http_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status,
            json={"detail": "safe fixture failure"},
            headers={"Retry-After": "37"},
            request=http_request,
        )

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.category == category
    assert captured.value.request_outcome == outcome
    assert captured.value.safe_to_failover is safe_to_failover
    assert captured.value.retry_after_seconds == 37
    assert "safe fixture failure" not in str(captured.value)


@pytest.mark.parametrize(
    ("failure", "outcome", "safe_to_failover"),
    [
        ("connect", ASRRequestOutcome.NOT_SUBMITTED, True),
        ("read", ASRRequestOutcome.UNKNOWN, False),
        ("protocol", ASRRequestOutcome.UNKNOWN, False),
    ],
)
def test_elevenlabs_transport_failure_never_blindly_retries(
    tmp_path,
    failure,
    outcome,
    safe_to_failover,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")

    def handler(http_request: httpx.Request) -> httpx.Response:
        if failure == "connect":
            raise httpx.ConnectError("fixture connect failure", request=http_request)
        if failure == "read":
            raise httpx.ReadTimeout("fixture read timeout", request=http_request)
        raise httpx.RemoteProtocolError("fixture truncated response", request=http_request)

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.request_outcome == outcome
    assert captured.value.safe_to_failover is safe_to_failover
    assert type(captured.value.__cause__).__name__ in str(captured.value)


def test_elevenlabs_transport_failure_detail_is_bounded_and_redacted(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")

    def handler(http_request: httpx.Request) -> httpx.Response:
        http_request.read()
        raise httpx.WriteError(
            "upload failed for https://private.example/audio using fixture-secret",
            request=http_request,
        )

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    message = str(captured.value)
    assert "WriteError" in message
    assert "[redacted-url]" in message
    assert "private.example" not in message
    assert "fixture-secret" not in message
    assert "upload read 18/18 bytes" in message
    assert len(message) <= 320
    assert captured.value.request_outcome is ASRRequestOutcome.UNKNOWN
    assert captured.value.safe_to_failover is False
    assert captured.value.audio_upload_completed is True


def test_elevenlabs_partial_upload_is_not_recorded_as_complete(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"x" * 200_000)

    class PartialUploadTransport(httpx.BaseTransport):
        def handle_request(self, http_request: httpx.Request) -> httpx.Response:
            for chunk in http_request.stream:
                if b"xxxxxxxx" in chunk:
                    break
            raise httpx.WriteError("fixture partial upload failure", request=http_request)

    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=PartialUploadTransport(),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    error = captured.value
    assert error.request_outcome is ASRRequestOutcome.UNKNOWN
    assert error.upload_bytes_read is not None
    assert error.upload_bytes_total == 200_000
    assert error.upload_bytes_read < error.upload_bytes_total
    assert error.audio_upload_completed is False
    assert f"upload read {error.upload_bytes_read}/200000 bytes" in str(error)


def test_elevenlabs_invalid_success_payload_is_accepted_and_not_retryable(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    adapter = ElevenLabsASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(
            lambda http_request: httpx.Response(
                200,
                content=b"not-json",
                request=http_request,
            )
        ),
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.category == ASRErrorCategory.PROVIDER_FAILURE
    assert captured.value.request_outcome == ASRRequestOutcome.ACCEPTED
    assert captured.value.safe_to_failover is False
