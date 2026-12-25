import json

import pytest

from podcast_news_lab.discovery.apple_episode_page import episode_page_payload, fetch_episode_page


def page(*, show="123", track="456", entitlement="free", canonical=None, media=None):
    schema = {
        "@type": "PodcastEpisode",
        "url": canonical or "https://podcasts.apple.com/cn/podcast/id123?i=456",
        "partOfSeries": {"name": "Public show"},
        "description": "Episode description",
    }
    item = {
        "adamId": track,
        "showAdamId": show,
        "entitlementState": entitlement,
        "showTitle": "Public show",
        "title": "Older episode",
        "releaseDate": "2025-01-01",
        "mediaEnclosures": media
        if media is not None
        else [
            {
                "streamUrl": "https://media.example.test/old.mp3",
                "mediaKinds": ["audio"],
                "duration": 60,
            }
        ],
    }
    return (
        '<script id="schema:episode" type="application/ld+json">'
        + json.dumps(schema)
        + '</script><script id="serialized-server-data" type="application/json">'
        + json.dumps({"data": {"nested": [item]}, "userTokenHash": "must-not-leave-adapter"})
        + "</script>"
    )


def test_page_extracts_public_episode_metadata_only():
    result = episode_page_payload(page(), collection_id="123", track_id="456")
    item = result["results"][0]
    assert item["trackId"] == "456" and item["collectionId"] == "123"
    assert item["episodeUrl"] == "https://media.example.test/old.mp3"
    assert item["trackTimeMillis"] == 60_000
    assert "must-not-leave" not in json.dumps(result)


@pytest.mark.parametrize(
    "overrides",
    [
        {"show": "999"},
        {"track": "999"},
        {"entitlement": "subscriber"},
        {"canonical": "https://podcasts.apple.com/cn/podcast/id123?i=999"},
        {"canonical": "https://example.test/cn/podcast/id123?i=456"},
        {"media": [{"streamUrl": "file:///secret", "mediaKinds": ["audio"]}]},
        {
            "media": [
                {"streamUrl": "https://user:secret@example.test/audio", "mediaKinds": ["audio"]}
            ]
        },
    ],
)
def test_page_refuses_wrong_identity_paid_or_unsafe_media(overrides):
    with pytest.raises(ValueError):
        episode_page_payload(page(**overrides), collection_id="123", track_id="456")


def test_invalid_identity_cannot_become_a_network_url():
    with pytest.raises(ValueError):
        fetch_episode_page(collection_id="123/../admin", track_id="456", country="cn")
