"""Public podcast popularity used to order equally relevant search results (ADR 0002)."""

from __future__ import annotations

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.popularity_store import PodcastPopularityStore
from podcast_news_lab.discovery.refresh_store import DiscoveryRefreshStore
from podcast_news_lab.discovery.search_popularity import PodcastPopularity
from podcast_news_lab.discovery.xyzrank import sync_xyzrank_popularity


@pytest.fixture
def database(tmp_path):
    database = Database(tmp_path / "popularity.sqlite3")
    database.migrate()
    return database


def _item(rank, name, authors, plays):
    return {"id": f"id-{rank}", "rank": rank, "name": name, "authorsText": authors,
            "avgPlayCount": plays}  # fmt: skip


def _pages(*pages):
    calls = []

    def fetch(kind, offset, limit):
        calls.append((kind, offset, limit))
        return pages[offset // limit]

    return fetch, calls


def test_the_whole_list_is_read_page_by_page_and_matched_by_name(database):
    first = [_item(rank, f"节目{rank}", "主播", 1000 - rank) for rank in range(1, 101)]
    first[0] = _item(1, "半拿铁 | 商业沉浮录", "刘飞Lufy、潇磊", 220000)
    last = [
        _item(101, "早咖啡", "声动活泼", 50000),
        _item(102, "早咖啡", "另一家", 9),
        _item(103, "柠檬拿铁", None, None),
    ]
    fetch, calls = _pages(first, last)
    outcome = sync_xyzrank_popularity(database, fetch_page=fetch, pause=lambda _s: None)
    assert outcome["podcasts"] == 103
    assert calls == [("podcasts", 0, 100), ("podcasts", 100, 100)]

    counts = PodcastPopularity(PodcastPopularityStore(database)).play_counts(
        [
            ("半拿铁｜商业沉浮录", "Apple 上的作者"),  # punctuation and width do not matter
            ("早咖啡", "声动活泼"),  # two listed shows: the one whose hosts match
            ("早咖啡", None),  # two listed shows and no way to choose: unknown
            ("柠檬拿铁", None),  # listed without a play count
            ("没上榜", None),
        ]
    )
    assert counts == [220000.0, 50000.0, None, None, None]


def test_an_incomplete_read_keeps_the_previous_list(database):
    fetch, _calls = _pages([_item(1, "旧榜单节目", None, 5)])
    sync_xyzrank_popularity(database, fetch_page=fetch, pause=lambda _s: None)

    def broken(kind, offset, limit):
        if offset:
            raise OSError("xyzrank unreachable")
        return [_item(rank, f"新{rank}", None, 1) for rank in range(1, 101)]

    with pytest.raises(OSError):
        sync_xyzrank_popularity(database, fetch_page=broken, pause=lambda _s: None)
    store = PodcastPopularity(PodcastPopularityStore(database))
    assert store.play_counts([("旧榜单节目", None), ("新1", None)]) == [5.0, None]


def test_the_list_refreshes_daily_once_seeded(database, tmp_path):
    def sources():
        return DiscoveryRefreshStore(database, tmp_path / "data", None).sources()

    assert not [source for source in sources() if source["provider"] == "popularity"]
    fetch, _calls = _pages([_item(1, "节目", None, 5)])
    sync_xyzrank_popularity(database, fetch_page=fetch, pause=lambda _s: None)
    (source,) = [source for source in sources() if source["provider"] == "popularity"]
    assert source["scope"] == "xyzrank" and source["interval_seconds"] == 86400
    fetched = PodcastPopularityStore(database).fetched_at("xyzrank-xiaoyuzhou")
    assert source["expires_at"] > fetched
