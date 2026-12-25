from podcast_news_lab.episodes.knowledge_service import (
    GEMINI_SINGLE_REQUEST_MAX_CHARS,
    _gemini_single_request_limit,
)


def test_gemini_budget_defaults_without_environment(monkeypatch):
    monkeypatch.delenv("PNLAB_GEMINI_SINGLE_REQUEST_MAX_CHARS", raising=False)
    assert _gemini_single_request_limit() == GEMINI_SINGLE_REQUEST_MAX_CHARS


def test_gemini_budget_accepts_positive_override(monkeypatch):
    monkeypatch.setenv("PNLAB_GEMINI_SINGLE_REQUEST_MAX_CHARS", "910000")
    assert _gemini_single_request_limit() == 910000


def test_gemini_budget_falls_back_for_invalid_override(monkeypatch):
    monkeypatch.setenv("PNLAB_GEMINI_SINGLE_REQUEST_MAX_CHARS", "not-a-number")
    assert _gemini_single_request_limit() == GEMINI_SINGLE_REQUEST_MAX_CHARS

    monkeypatch.setenv("PNLAB_GEMINI_SINGLE_REQUEST_MAX_CHARS", "0")
    assert _gemini_single_request_limit() == GEMINI_SINGLE_REQUEST_MAX_CHARS
