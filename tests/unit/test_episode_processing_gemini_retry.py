from __future__ import annotations

import httpx
import pytest

from podcast_news_lab.ai_provider import ProviderOutputLimit
from podcast_news_lab.episodes.knowledge_spine_service import EditorialStageExhausted
from podcast_news_lab.episodes.processing_service import (
    EpisodeProcessingService,
    _is_retryable_knowledge_error,
    _knowledge_retry_count,
)


def test_gemini_retry_budget_is_bounded_and_provider_aware(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PNLAB_GEMINI_KNOWLEDGE_RETRIES", "99")
    assert _knowledge_retry_count({"model": "gemini-3.8-flash-high"}) == 2
    # Other models get one retry too (a DeepSeek JSON slip used to fail the whole stage).
    assert _knowledge_retry_count({"model": "deepseek-v4.1-flash-1017"}) == 1
    monkeypatch.setenv("PNLAB_KNOWLEDGE_RETRIES", "0")
    assert _knowledge_retry_count({"model": "gpt-5.6"}) == 0


def test_knowledge_retry_reuses_only_the_failed_stage() -> None:
    calls: list[str] = []

    class FakeAI:
        def generate(self, episode_id: int, *, task: str, provider_id: int) -> dict[str, object]:
            del episode_id, provider_id
            calls.append(task)
            if task == "knowledge" and calls.count("knowledge") == 1:
                raise ValueError("Knowledge expansion failed validation")
            return {"task": task}

    service = EpisodeProcessingService.__new__(EpisodeProcessingService)
    service.episode_ai_service = FakeAI()
    result = service._generate_gemini_knowledge_with_retry(
        4256,
        provider_id=7,
        provider={"model": "gemini-3.8-flash-high"},
    )

    assert result == {"task": "knowledge"}
    assert calls == ["knowledge", "knowledge"]


def test_non_gemini_and_configuration_errors_are_not_retryable() -> None:
    assert not _is_retryable_knowledge_error(ValueError("API key is not configured"))
    assert not _is_retryable_knowledge_error(ValueError("Provider is disabled"))
    assert _is_retryable_knowledge_error(ValueError("AI output is not a JSON object"))
    assert not _is_retryable_knowledge_error(EditorialStageExhausted("source remains invalid"))
    # The same request would stop at the same output-token limit again.
    assert not _is_retryable_knowledge_error(ProviderOutputLimit("output token limit"))


@pytest.mark.parametrize("status", [400, 401, 403, 404, 408, 422, 429, 500, 502, 503, 504])
def test_permanent_provider_http_errors_do_not_repeat_paid_work(status: int) -> None:
    response = httpx.Response(status, request=httpx.Request("POST", "https://example.test/v1"))
    assert not _is_retryable_knowledge_error(
        httpx.HTTPStatusError("rejected", request=response.request, response=response)
    )


@pytest.mark.parametrize(
    "error",
    [
        httpx.ReadTimeout("accepted but no response"),
        httpx.ReadError("disconnected"),
        httpx.ConnectError("CERTIFICATE_VERIFY_FAILED"),
    ],
)
def test_ambiguous_submission_and_tls_failures_do_not_retry(error: Exception) -> None:
    assert not _is_retryable_knowledge_error(error)


def test_connection_never_opened_can_retry_without_resending_accepted_work() -> None:
    assert _is_retryable_knowledge_error(httpx.ConnectTimeout("connect timed out"))
    assert not _is_retryable_knowledge_error(httpx.RemoteProtocolError("upstream disconnected"))
