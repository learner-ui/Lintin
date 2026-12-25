from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from unittest.mock import Mock

import pytest

from podcast_news_lab.presentation import transcript_alignment_cache as cache


@pytest.fixture(autouse=True)
def clear_cache():
    cache._aligned.cache_clear()
    yield
    cache._aligned.cache_clear()


def inputs():
    return dict(
        sections=[{"title": "开场", "paragraphs": ["今天聊播客。"]}],
        segments=[{"text": "今天聊播客。", "start_seconds": 0, "end_seconds": 4}],
        outline=[{"title": "开场", "start_seconds": 0, "end_seconds": 4}],
        speaker_turns=[{"speaker": "A", "start_seconds": 0, "end_seconds": 4}],
        word_timestamps=[{"text": "今天聊播客。", "start_seconds": 0, "end_seconds": 4}],
    )


def test_alignment_matches_original_and_isolates_return_mutation(monkeypatch):
    args = inputs()
    expected = cache.build_timed_transcript_sentences(**args)
    spy = Mock(wraps=cache.build_timed_transcript_sentences)
    monkeypatch.setattr(cache, "build_timed_transcript_sentences", spy)
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(lambda _: cache.cached_timed_transcript_sentences(**args), range(8))
        )
    assert all(result == expected for result in results)
    results[0][0]["text"] = "changed"
    assert cache.cached_timed_transcript_sentences(**args) == expected
    assert spy.call_count == 1


@pytest.mark.parametrize("field", list(inputs()))
def test_every_input_change_invalidates(field, monkeypatch):
    args = inputs()
    spy = Mock(wraps=cache.build_timed_transcript_sentences)
    monkeypatch.setattr(cache, "build_timed_transcript_sentences", spy)
    cache.cached_timed_transcript_sentences(**args)
    changed = deepcopy(args)
    changed[field] = []
    actual = cache.cached_timed_transcript_sentences(**changed)
    assert spy.call_count == 2
    assert actual == spy._mock_wraps(**changed)


def test_failures_are_not_cached_and_large_inputs_bypass(monkeypatch):
    spy = Mock(side_effect=RuntimeError("failed"))
    monkeypatch.setattr(cache, "build_timed_transcript_sentences", spy)
    for _ in range(2):
        with pytest.raises(RuntimeError):
            cache.cached_timed_transcript_sentences(**inputs())
    assert spy.call_count == 2
    assert cache._aligned.cache_info().currsize == 0
    spy.side_effect = None
    spy.return_value = []
    monkeypatch.setattr(cache, "_MAX_INPUT_BYTES", 1)
    for _ in range(2):
        assert cache.cached_timed_transcript_sentences(**inputs()) == []
    assert cache._aligned.cache_info().currsize == 0


def test_alignment_cache_is_bounded():
    for index in range(12):
        args = inputs()
        args["sections"][0]["title"] = str(index)
        cache.cached_timed_transcript_sentences(**args)
    assert cache._aligned.cache_info().currsize == 8
