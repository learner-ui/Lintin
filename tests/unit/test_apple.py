from __future__ import annotations

import pytest

from podcast_news_lab.feeds.apple import (
    AppleLookupError,
    extract_collection_id,
    validate_lookup_payload,
)


def test_extract_collection_id() -> None:
    url = (
        "https://podcasts.apple.com/cn/podcast/"
        "%E5%A3%B0%E5%8A%A8%E6%97%A9%E5%92%96%E5%95%A1/id1573189055"
    )
    assert extract_collection_id(url) == "1573189055"
    assert extract_collection_id("1573189055") == "1573189055"


def test_extract_collection_id_rejects_non_apple_shape() -> None:
    with pytest.raises(ValueError):
        extract_collection_id("https://example.com/podcast/no-id")


def test_lookup_validation() -> None:
    payload = {
        "resultCount": 1,
        "results": [
            {
                "collectionId": 1573189055,
                "kind": "podcast",
                "wrapperType": "track",
                "collectionName": "声动早咖啡",
                "artistName": "声动活泼",
                "feedUrl": "https://example.com/feed.xml",
            }
        ],
    }
    result = validate_lookup_payload(payload, "1573189055")
    assert result.feed_url == "https://example.com/feed.xml"
    assert result.collection_id == "1573189055"


@pytest.mark.parametrize(
    "payload",
    [
        {"resultCount": 0, "results": []},
        {
            "resultCount": 1,
            "results": [
                {
                    "collectionId": 1,
                    "kind": "podcast",
                    "collectionName": "x",
                    "feedUrl": "https://example.com/feed.xml",
                }
            ],
        },
        {
            "resultCount": 1,
            "results": [
                {
                    "collectionId": 1573189055,
                    "kind": "podcast",
                    "collectionName": "x",
                }
            ],
        },
    ],
)
def test_lookup_validation_rejects_bad_payload(payload: object) -> None:
    with pytest.raises(AppleLookupError):
        validate_lookup_payload(payload, "1573189055")
