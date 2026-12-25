from __future__ import annotations

import pytest

from podcast_news_lab.feeds.apple import resolve_apple_url
from podcast_news_lab.feeds.rss import fetch_rss


@pytest.mark.integration
def test_live_apple_lookup_and_rss() -> None:
    apple = resolve_apple_url("https://podcasts.apple.com/cn/podcast/id1573189055")
    result = fetch_rss(apple.feed_url, 3, apple=apple)
    assert apple.collection_id == "1573189055"
    assert len(result.episodes) == 3
    assert result.episodes == sorted(
        result.episodes, key=lambda episode: episode.published_at, reverse=True
    )
