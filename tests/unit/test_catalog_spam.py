"""Engagement-selling spam is dropped from directory results; real shows are kept.

The labelled samples live in the iOS parity exporter so Python and Swift judge the same cases.
"""

import hashlib
import importlib.util
import json
from pathlib import Path

from podcast_news_lab.discovery.apple_directory import parse_episodes, parse_podcasts
from podcast_news_lab.discovery.catalog_spam import is_spam_episode, is_spam_podcast

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "mobile_catalog_spam_fixtures", ROOT / "scripts/export_mobile_catalog_spam_fixtures.py"
)
assert SPEC and SPEC.loader
samples = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(samples)


def test_spam_shows_are_recognised_and_real_shows_kept():
    for title, author, count in samples.SPAM_PODCASTS:
        assert is_spam_podcast(title, author, count), title
    for title, author, count in samples.REAL_PODCASTS:
        assert not is_spam_podcast(title, author, count), title


def test_episode_results_without_an_author():
    for title, show in samples.SPAM_EPISODES:
        assert is_spam_episode(title, show), title
    for title, show in samples.REAL_EPISODES:
        assert not is_spam_episode(title, show), title


def test_ios_parity_fixture_is_current():
    payload = samples.fixture_bytes()
    assert payload == samples.TARGET.read_bytes(), "run export_mobile_catalog_spam_fixtures.py"
    fixture = json.loads(payload)
    assert (
        fixture["source_sha256"]
        == hashlib.sha256((ROOT / fixture["source"]).read_bytes()).hexdigest()
    )


def test_the_apple_adapter_drops_spam_before_any_consumer_sees_it():
    def podcast(collection_id, title, author, count):
        return {"wrapperType": "track", "kind": "podcast", "collectionId": collection_id,
                "collectionName": title, "artistName": author, "trackCount": count}  # fmt: skip

    payload = {
        "results": [
            podcast(1794422481, "资讯早7点", "王子Wz", 434),
            podcast(6803021900, *samples.SPAM_PODCASTS[0]),
            podcast(6825247874, *samples.SPAM_PODCASTS[1]),
        ]
    }
    assert [item.title for item in parse_podcasts(payload)] == ["资讯早7点"]

    def episode(track_id, title, show):
        return {"wrapperType": "podcastEpisode", "kind": "podcast-episode", "trackId": track_id,
                "collectionId": 1, "trackName": title, "collectionName": show}  # fmt: skip

    episodes = parse_episodes(
        {
            "results": [
                episode(11, "0917 今天可买“十一”车票", "资讯早7点"),
                episode(12, *samples.SPAM_EPISODES[1]),
            ]
        },
        podcasts_by_id={},
    )
    assert [item.track_id for item in episodes] == ["11"]
