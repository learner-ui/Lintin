from __future__ import annotations

import json
from contextlib import contextmanager

import httpx
import pytest

from podcast_news_lab.asr import tingwu as legacy_tingwu
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRRequestOutcome,
    build_asr_job_identity,
)
from podcast_news_lab.asr.tingwu import TingwuASRAdapter
from podcast_news_lab.asr.tingwu_transcript import (
    _code_category,
    _safe_raw_body,
    _source_language,
    normalize_tingwu_transcript,
)

from .support import FIXTURES, request


def test_tingwu_fixture_preserves_paragraph_speakers_and_millisecond_words(tmp_path) -> None:
    raw = json.loads((FIXTURES / "tingwu_offline_paragraphs.json").read_text())

    transcript = normalize_tingwu_transcript(
        raw,
        request(tmp_path),
        task_id="fixture-tingwu-task-001",
    )

    assert transcript.provider == "tingwu"
    assert transcript.model == "tingwu-offline-2023-09-30"
    assert transcript.request_id == "fixture-tingwu-task-001"
    assert transcript.language == "cn"
    assert transcript.text == "欢迎来到星河电台。\n今天我们讨论月球种子实验。"
    assert [segment.speaker for segment in transcript.segments] == ["1", "2"]
    assert transcript.words[0].start_seconds == 0.2
    assert transcript.words[1].end_seconds == 4.6
    assert transcript.capabilities.speaker_diarization is True
    assert transcript.capabilities.word_timestamps is True
    assert transcript.capabilities.segment_timestamps is True


def test_tingwu_transcript_boundary_keeps_legacy_export_and_redacts_transport_urls() -> None:
    assert legacy_tingwu.normalize_tingwu_transcript is normalize_tingwu_transcript
    assert _source_language("zh") == "cn"
    assert _source_language("en") == "en"
    assert _source_language("zh-en-mixed") == "fspk"
    assert _source_language(None) == "auto"
    assert _code_category({"Code": "InvalidAccessKeyId"}) == ASRErrorCategory.AUTHENTICATION
    assert _code_category({"Message": "quota exceeded"}) == ASRErrorCategory.RATE_LIMITED
    assert _code_category({"Message": "unsupported format"}) == ASRErrorCategory.INVALID_REQUEST
    assert b"Signature" not in _safe_raw_body(
        {"Result": {"Transcription": "https://private.example/result?Signature=secret"}}
    )


def test_tingwu_transcript_boundary_rejects_non_list_paragraphs(tmp_path) -> None:
    with pytest.raises(ValueError, match="paragraphs must be a list"):
        normalize_tingwu_transcript(
            {"Transcription": {"Paragraphs": {"unexpected": "object"}}},
            request(tmp_path),
            task_id="fixture-invalid-task",
        )


class FakeTingwuStager:
    def __init__(self, *, cleanup_error: bool = False) -> None:
        self.entered = 0
        self.cleaned = 0
        self.cleanup_error = cleanup_error

    @contextmanager
    def stage(self, audio_path, audio_sha256):  # noqa: ANN001, ANN201
        assert audio_path.name == "episode.m4a"
        assert audio_sha256 == "a" * 64
        self.entered += 1
        try:
            yield "https://private-oss.test/audio.m4a?Signature=never-persist"
        finally:
            self.cleaned += 1
            if self.cleanup_error:
                from podcast_news_lab.asr.tingwu import TingwuStagingError

                raise TingwuStagingError(
                    "Tingwu OSS staging cleanup failed",
                    upload_attempted=True,
                )


class FakeTingwuTaskClient:
    def __init__(self, task_infos: list[object]) -> None:
        self.task_infos = task_infos
        self.create_calls: list[dict] = []
        self.get_calls: list[str] = []

    def create_task(self, **kwargs):  # noqa: ANN003, ANN201
        self.create_calls.append(kwargs)
        return {
            "Code": "0",
            "Message": "Success.",
            "Data": {"TaskId": "fixture-tingwu-task-001", "TaskStatus": "ONGOING"},
        }

    def get_task_info(self, task_id):  # noqa: ANN001, ANN201
        self.get_calls.append(task_id)
        value = self.task_infos.pop(0)
        if isinstance(value, Exception):
            raise value
        return value


class TrackingMockTransport(httpx.MockTransport):
    def __init__(self, handler):  # noqa: ANN001
        super().__init__(handler)
        self.closed = False

    def close(self) -> None:
        self.closed = True
        super().close()


def test_tingwu_adapter_stages_privately_submits_once_polls_and_redacts_urls(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    raw = (FIXTURES / "tingwu_offline_paragraphs.json").read_bytes()
    stager = FakeTingwuStager()
    task_client = FakeTingwuTaskClient(
        [
            {"Code": "0", "Data": {"TaskStatus": "ONGOING"}},
            {
                "Code": "0",
                "Data": {
                    "TaskStatus": "COMPLETED",
                    "Result": {
                        "Transcription": (
                            "https://result-oss.test/transcript.json?Signature=never-persist"
                        )
                    },
                },
            },
        ]
    )
    result_urls: list[str] = []

    def handler(http_request: httpx.Request) -> httpx.Response:
        result_urls.append(str(http_request.url))
        return httpx.Response(
            200,
            content=raw,
            headers={"Content-Type": "application/json"},
            request=http_request,
        )

    result_transport = TrackingMockTransport(handler)
    adapter = TingwuASRAdapter(
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        task_client=task_client,
        stager=stager,
        result_transport=result_transport,
        poll_interval_seconds=0,
    )

    response = adapter.transcribe_with_response(transcript_request)
    identity = build_asr_job_identity(
        transcript_request,
        provider=adapter.provider,
        model=adapter.model,
        provider_options=adapter.identity_options,
    )

    assert len(task_client.create_calls) == 1
    assert task_client.create_calls[0]["source_language"] == "cn"
    assert task_client.get_calls == ["fixture-tingwu-task-001"] * 2
    assert result_urls == ["https://result-oss.test/transcript.json?Signature=never-persist"]
    assert stager.entered == stager.cleaned == 1
    assert result_transport.closed is True
    assert response.transcript.request_id == "fixture-tingwu-task-001"
    assert b"Signature" not in response.raw_body
    serialized = identity.model_dump_json()
    for forbidden in (
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        "Signature",
    ):
        assert forbidden not in serialized


def test_tingwu_poll_failure_is_accepted_never_resubmitted_and_cleans_staging(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    stager = FakeTingwuStager()
    task_client = FakeTingwuTaskClient([RuntimeError("fixture poll failure")])
    adapter = TingwuASRAdapter(
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        task_client=task_client,
        stager=stager,
        poll_interval_seconds=0,
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.request_outcome == ASRRequestOutcome.ACCEPTED
    assert captured.value.safe_to_failover is False
    assert len(task_client.create_calls) == 1
    assert task_client.get_calls == ["fixture-tingwu-task-001"]
    assert stager.entered == stager.cleaned == 1


def test_tingwu_result_client_closes_when_result_download_fails(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    stager = FakeTingwuStager()
    task_client = FakeTingwuTaskClient(
        [
            {
                "Code": "0",
                "Data": {
                    "TaskStatus": "COMPLETED",
                    "Result": {"Transcription": "https://result.test/transcript.json"},
                },
            }
        ]
    )
    result_transport = TrackingMockTransport(
        lambda http_request: httpx.Response(503, request=http_request)
    )
    adapter = TingwuASRAdapter(
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        task_client=task_client,
        stager=stager,
        result_transport=result_transport,
        poll_interval_seconds=0,
    )

    with pytest.raises(ASRProviderError, match="result download returned HTTP 503"):
        adapter.transcribe(transcript_request)

    assert result_transport.closed is True
    assert stager.cleaned == 1


def test_tingwu_rejected_create_task_can_classify_auth_without_resubmission(tmp_path) -> None:
    class RejectedTingwuTaskClient(FakeTingwuTaskClient):
        def create_task(self, **kwargs):  # noqa: ANN003, ANN201
            self.create_calls.append(kwargs)
            return {"Code": "InvalidAccessKeyId", "Message": "Access denied"}

    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    stager = FakeTingwuStager()
    task_client = RejectedTingwuTaskClient([])
    adapter = TingwuASRAdapter(
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        task_client=task_client,
        stager=stager,
        poll_interval_seconds=0,
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.category == ASRErrorCategory.AUTHENTICATION
    assert captured.value.request_outcome == ASRRequestOutcome.REJECTED
    assert captured.value.safe_to_failover is True
    assert len(task_client.create_calls) == 1
    assert task_client.get_calls == []
    assert stager.entered == stager.cleaned == 1


def test_tingwu_cleanup_failure_after_task_acceptance_stops_without_resubmit(tmp_path) -> None:
    transcript_request = request(tmp_path)
    transcript_request.audio_path.write_bytes(b"safe-audio-fixture")
    raw = (FIXTURES / "tingwu_offline_paragraphs.json").read_bytes()
    stager = FakeTingwuStager(cleanup_error=True)
    task_client = FakeTingwuTaskClient(
        [
            {
                "Code": "0",
                "Data": {
                    "TaskStatus": "COMPLETED",
                    "Result": {"Transcription": "https://result.test/transcript.json"},
                },
            }
        ]
    )
    adapter = TingwuASRAdapter(
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        task_client=task_client,
        stager=stager,
        result_transport=httpx.MockTransport(
            lambda http_request: httpx.Response(200, content=raw, request=http_request)
        ),
        poll_interval_seconds=0,
    )

    with pytest.raises(ASRProviderError) as captured:
        adapter.transcribe(transcript_request)

    assert captured.value.request_outcome == ASRRequestOutcome.ACCEPTED
    assert captured.value.safe_to_failover is False
    assert len(task_client.create_calls) == 1
    assert stager.cleaned == 1
