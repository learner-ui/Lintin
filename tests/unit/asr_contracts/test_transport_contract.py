from __future__ import annotations

import json

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderPort,
    ASRRequestOutcome,
)
from podcast_news_lab.asr.local_adapter import LocalASRAdapter
from podcast_news_lab.asr.normalizer import (
    transcript_result_from_canonical,
)
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment

from .support import FIXTURES, request


def test_local_backend_implements_provider_port_without_changing_legacy_result(tmp_path) -> None:
    class FakeLocalBackend(ASRBackend):
        name = "fake-local"
        model = "fake-local-model"

        def transcribe(self, audio_path, language, initial_prompt):  # noqa: ANN001, ANN201
            assert audio_path == tmp_path / "episode.m4a"
            assert language == "zh"
            assert initial_prompt
            return TranscriptResult(
                text="忠实原句",
                language="zh",
                segments=[TranscriptSegment(start_seconds=0, end_seconds=2, text="忠实原句")],
                backend=self.name,
                model=self.model,
                timestamp_origin="model_segment",
            )

    adapter = LocalASRAdapter(FakeLocalBackend())

    assert isinstance(adapter, ASRProviderPort)
    canonical = adapter.transcribe(request(tmp_path))
    restored = transcript_result_from_canonical(canonical)

    assert canonical.provider == "local"
    assert canonical.text == "忠实原句"
    assert canonical.words == []
    assert canonical.capabilities.speaker_diarization is False
    assert restored.text == "忠实原句"
    assert restored.segments[0].text == "忠实原句"
    assert restored.timestamp_origin == "model_segment"


def test_incomplete_read_outcome_is_not_safe_for_key_failover() -> None:
    fixture = json.loads((FIXTURES / "elevenlabs_incomplete_read.json").read_text())
    error = ASRProviderError(
        fixture["exception_type"],
        category=ASRErrorCategory.TRANSIENT,
        request_outcome=ASRRequestOutcome(fixture["request_outcome"]),
    )

    assert error.safe_to_failover is fixture["expected_safe_to_failover"]


def test_rejected_request_can_move_to_another_credential() -> None:
    error = ASRProviderError(
        "rate limited before acceptance",
        category=ASRErrorCategory.RATE_LIMITED,
        request_outcome=ASRRequestOutcome.REJECTED,
        retry_after_seconds=30,
    )

    assert error.safe_to_failover is True
    assert error.retry_after_seconds == 30


def test_invalid_request_does_not_rotate_credentials() -> None:
    error = ASRProviderError(
        "unsupported audio option",
        category=ASRErrorCategory.INVALID_REQUEST,
        request_outcome=ASRRequestOutcome.REJECTED,
    )

    assert error.safe_to_failover is False
