from types import SimpleNamespace

import pytest

from podcast_news_lab.discovery.apple_directory import AppleDirectoryError
from podcast_news_lab.discovery.apple_directory_cache import (
    AppleDirectoryBudgetExceeded,
    AppleDirectoryCache,
)
from podcast_news_lab.discovery.apple_regional_search import regional_search, search_regions


def bundle(podcasts, episodes=(), errors=()):
    return SimpleNamespace(
        podcasts=podcasts,
        episodes=episodes,
        errors=errors,
        as_payload=lambda: {"podcasts": podcasts, "episodes": episodes},
    )


def test_regional_dedup_provenance_round_robin_and_no_title_merge():
    calls = []

    class Client:
        def search_content(self, **kwargs):
            region = kwargs["country"]
            calls.append(kwargs)
            if region == "tw":
                raise AppleDirectoryError("region offline")
            return bundle(
                [
                    {"collection_id": "same", "title": "Business", "feed_url": "https://a/feed"},
                    {
                        "collection_id": region,
                        "title": "Same title",
                        "feed_url": f"https://{region}/feed",
                    },
                    {
                        "collection_id": region + "alias",
                        "title": "Alternate name",
                        "feed_url": "https://a/feed",
                    },
                ],
                [
                    {
                        "track_id": region,
                        "enclosure_url": "https://a/audio.mp3",
                        "title": "Shared episode",
                    },
                    {
                        "track_id": region + "unique",
                        "enclosure_url": f"https://{region}/audio.mp3",
                        "title": "Same title",
                    },
                ],
            )

    r = regional_search(Client(), query="商业", country="cn", podcast_limit=50, episode_limit=100)
    assert [p["collection_id"] for p in r["podcasts"]] == ["same", "cn", "hk", "us"]
    assert r["podcasts"][0]["source_storefronts"] == ["cn", "hk", "us"]
    assert r["podcasts"][0]["country"] == "cn"
    assert len(r["episodes"]) == 4
    assert r["sources"][2]["status"] == "error" and r["errors"]
    assert [c["matched_podcast_limit"] for c in calls] == [2, 0, 0, 0]
    assert search_regions("science", "cn") == ("cn", "us", "gb")


def test_all_regions_fail_and_merge_has_bounded_capacity():
    class Failed:
        def search_content(self, **kwargs):
            raise AppleDirectoryError("offline")

    with pytest.raises(AppleDirectoryError):
        regional_search(Failed(), query="商业", country="cn", podcast_limit=50, episode_limit=100)

    class Many:
        def search_content(self, **kwargs):
            return bundle(
                [],
                [
                    {"track_id": f"{kwargs['country']}-{i}", "enclosure_url": None}
                    for i in range(100)
                ],
            )

    r = regional_search(Many(), query="商业", country="cn", podcast_limit=50, episode_limit=100)
    assert len(r["episodes"]) == 200
    assert [e["country"] for e in r["episodes"][:4]] == ["cn", "hk", "tw", "us"]


def test_provider_budget_does_not_block_cache_and_recovers_without_sleep():
    now = [0]
    cache = AppleDirectoryCache(clock=lambda: now[0], request_limit=2)
    assert cache.get("a", lambda: 1) == 1
    assert cache.get("b", lambda: 2) == 2
    assert cache.get("a", lambda: 99) == 1
    with pytest.raises(AppleDirectoryBudgetExceeded):
        cache.get("c", lambda: 3)
    assert not cache.pending
    now[0] = 60
    assert cache.get("c", lambda: 3) == 3
