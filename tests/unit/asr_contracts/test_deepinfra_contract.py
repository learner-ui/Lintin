from __future__ import annotations

import json

import httpx
import pytest

from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderPort,
    ASRProviderResponsePort,
    ASRRequestOutcome,
    build_asr_job_identity,
)
from podcast_news_lab.asr.deepinfra import (
    DeepInfraASRAdapter,
    normalize_deepinfra_transcript,
)

from .support import FIXTURES, request


def test_deepinfra_fixture_preserves_segments_without_inventing_word_timestamps(
    tmp_path,
) -> None:
    raw = json.loads((FIXTURES / "deepinfra_qwen3_segments.json").read_text())

    transcript = normalize_deepinfra_transcript(raw, request(tmp_path))

    assert transcript.provider == "deepinfra"
    assert transcript.model == "Qwen/Qwen3-ASR-1.7B"
    assert transcript.request_id == "fixture-deepinfra-001"
    assert transcript.language == "chinese"
    assert [segment.start_seconds for segment in transcript.segments] == [0.2, 2.0]
    assert transcript.words == []
    assert transcript.capabilities.speaker_diarization is False
    assert transcript.capabilities.word_timestamps is False
    assert transcript.capabilities.segment_timestamps is True


def test_deepinfra_http_adapter_sends_official_multipart_and_keeps_raw_separate(
    tmp_path,
) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    raw = (FIXTURES / "deepinfra_qwen3_segments.json").read_bytes()

    def handler(http_request: httpx.Request) -> httpx.Response:
        body = http_request.read()
        assert http_request.method == "POST"
        assert http_request.url == ("https://api.deepinfra.com/v1/inference/Qwen/Qwen3-ASR-1.7B")
        assert http_request.headers["Authorization"] == "bearer fixture-secret"
        assert "multipart/form-data" in http_request.headers["Content-Type"]
        assert b'name="audio"' in body
        assert b"safe-audio-fixture" in body
        assert b"fixture-secret" not in body
        return httpx.Response(
            200,
            content=raw,
            headers={"Content-Type": "application/json"},
            request=http_request,
        )

    adapter = DeepInfraASRAdapter(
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
    assert response.transcript.request_id == "fixture-deepinfra-001"
    assert response.transcript.capabilities.word_timestamps is False
    assert "fixture-secret" not in identity.model_dump_json()


def test_deepinfra_adapter_context_closes_owned_http_client(tmp_path) -> None:
    adapter = DeepInfraASRAdapter(
        "fixture-secret",
        transport=httpx.MockTransport(lambda request: httpx.Response(500, request=request)),
    )

    assert adapter._client.is_closed is False
    with adapter as managed:
        assert managed is adapter
    assert adapter._client.is_closed is True
    adapter.close()
    assert adapter._client.is_closed is True


@pytest.mark.parametrize(
    ("status", "category", "outcome", "safe_to_failover"),
    [
        (401, ASRErrorCategory.AUTHENTICATION, ASRRequestOutcome.REJECTED, True),
        (402, ASRErrorCategory.PROVIDER_FAILURE, ASRRequestOutcome.REJECTED, True),
        (429, ASRErrorCategory.RATE_LIMITED, ASRRequestOutcome.REJECTED, True),
        (422, ASRErrorCategory.INVALID_REQUEST, ASRRequestOutcome.REJECTED, False),
        (500, ASRErrorCategory.PROVIDER_FAILURE, ASRRequestOutcome.UNKNOWN, False),
    ],
)
def test_deepinfra_http_errors_preserve_safe_request_outcome(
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
            json={"error": "safe fixture failure"},
            headers={"Retry-After": "37"},
            request=http_request,
        )

    adapter = DeepInfraASRAdapter(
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
