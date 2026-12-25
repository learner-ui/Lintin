from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from unittest.mock import Mock

import pytest

from podcast_news_lab.search import related
from podcast_news_lab.search import related_cache as cache

TARGET = {
    "id": 1,
    "podcast_id": 1,
    "title": "OpenAI latency 汽车",
    "description": "latency latency",
}
CANDIDATES = [
    {"id": 2, "podcast_id": 1, "title": "OpenAI 汽车", "description": "latency API"},
    {"id": 3, "podcast_id": 2, "title": "汽车测评", "description": "OpenAI latency"},
]


@pytest.fixture(autouse=True)
def clear_cache():
    cache._rankings.clear()
    related._cached_title_terms.cache_clear()
    yield
    cache._rankings.clear()
    related._cached_title_terms.cache_clear()


def test_cached_ranking_matches_uncached_and_coalesces_concurrent_requests(monkeypatch):
    expected = related.rank_related_episodes(TARGET, CANDIDATES)
    spy = Mock(wraps=cache.rank_related_episodes)
    monkeypatch.setattr(cache, "rank_related_episodes", spy)
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(lambda _: cache.cached_rank_related_episodes(TARGET, CANDIDATES), range(8))
        )
    assert all(result == expected for result in results)
    assert spy.call_count == 1
    # The title feature optimization is also equivalent to the original tokenizer.
    monkeypatch.setattr(related, "_title_terms", lambda value: set(related._terms(value)))
    assert related.rank_related_episodes(TARGET, CANDIDATES) == expected


@pytest.mark.parametrize("scope", ["target", "candidate"])
@pytest.mark.parametrize("field", ["id", "podcast_id", "title", "description"])
def test_metadata_changes_invalidate(scope, field, monkeypatch):
    spy = Mock(wraps=cache.rank_related_episodes)
    monkeypatch.setattr(cache, "rank_related_episodes", spy)
    cache.cached_rank_related_episodes(TARGET, CANDIDATES)
    target, candidates = deepcopy(TARGET), deepcopy(CANDIDATES)
    row = target if scope == "target" else candidates[0]
    row[field] = 9 if field.endswith("id") else "不同的新内容"
    actual = cache.cached_rank_related_episodes(target, candidates)
    assert spy.call_count == 2
    assert actual == related.rank_related_episodes(target, candidates)


def test_membership_order_limit_and_eviction(monkeypatch):
    spy = Mock(wraps=cache.rank_related_episodes)
    monkeypatch.setattr(cache, "rank_related_episodes", spy)
    for candidates, limit in [
        (CANDIDATES, 8),
        (CANDIDATES[:1], 8),
        (CANDIDATES[::-1], 8),
        (CANDIDATES, 1),
    ]:
        assert cache.cached_rank_related_episodes(
            TARGET, candidates, limit=limit
        ) == related.rank_related_episodes(TARGET, candidates, limit=limit)
    assert spy.call_count == 4
    for index in range(12):
        cache.cached_rank_related_episodes({**TARGET, "id": index}, CANDIDATES)
    assert len(cache._rankings) == 8


def test_failure_not_cached(monkeypatch):
    spy = Mock(side_effect=RuntimeError("failed"))
    monkeypatch.setattr(cache, "rank_related_episodes", spy)
    for _ in range(2):
        with pytest.raises(RuntimeError):
            cache.cached_rank_related_episodes(TARGET, CANDIDATES)
    assert spy.call_count == 2
    assert not cache._rankings


@pytest.mark.parametrize(
    "left,right",
    [
        ({"title": "ab", "description": "c"}, {"title": "a", "description": "bc"}),
        ({"title": None}, {"title": "null"}),
        ({"title": ""}, {"title": None}),
        ({"id": 1}, {"id": "1"}),
        ({"id": True}, {"id": 1}),
        ({"title": '引号"\\\n\x00中文'}, {"title": '引号"\\\n\x00中闻'}),
    ],
)
def test_fingerprint_preserves_field_boundaries_types_and_unicode(left, right):
    assert cache._ranking_fingerprint(left, [], 8) != cache._ranking_fingerprint(right, [], 8)


def test_fingerprint_is_stable_and_does_not_include_display_only_fields():
    target = {**TARGET, "image_url": "old.png"}
    key = cache._ranking_fingerprint(target, CANDIDATES, 8)
    assert key == cache._ranking_fingerprint(dict(reversed(list(target.items()))), CANDIDATES, 8)
    target["image_url"] = "new.png"
    assert key == cache._ranking_fingerprint(target, CANDIDATES, 8)
