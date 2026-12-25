import json

import pytest

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.refresh_worker import select_sources
from podcast_news_lab.discovery.youtube_transfer import (
    MAX_TRANSFER_BYTES,
    collect_youtube_payloads,
    import_youtube_transfer,
    read_transfer,
)


def _video(video_id: str, title: str) -> dict:
    return {
        "id": video_id,
        "title": title,
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "webpage_url": f"https://www.youtube.com/watch?v={video_id}",
        "channel": "Example Channel",
        "channel_id": "UCexample",
        "channel_url": "https://www.youtube.com/channel/UCexample",
        "duration": 1800,
        "timestamp": 1792900000,
        "upload_date": "20261020",
        "description": "A long conversation about AI agents.",
    }


def test_collected_metadata_imports_through_the_same_snapshot_path(tmp_path):
    def extractor(query: str, limit: int) -> dict:
        if "broken" in query:
            raise RuntimeError("network unreachable")
        return {
            "entries": [_video("abc12345678", f"{query} 一期"), _video("def12345678", "第二期")]
        }

    data = collect_youtube_payloads(
        ("AI Agent podcast", "broken podcast"),
        scope="global",
        results_per_query=2,
        limit=10,
        extractor=extractor,
    )
    path = tmp_path / "transfer.json"
    path.write_text(json.dumps(data, ensure_ascii=False))
    database = Database(tmp_path / "server.sqlite3")
    database.migrate()
    outcome = import_youtube_transfer(database, read_transfer(path))
    assert len(outcome.episode_ids) == 2
    assert [failure.query for failure in outcome.failures] == ["broken podcast"]
    with database.connect() as connection:
        snapshot = connection.execute(
            "SELECT provider, status, item_count FROM discovery_episode_snapshots"
        ).fetchone()
        audio = connection.execute("SELECT COUNT(*) FROM artifacts WHERE kind='audio'").fetchone()
    assert tuple(snapshot) == ("youtube-yt-dlp-search", "SUCCEEDED", 2)
    assert audio[0] == 0, "metadata only"


def test_transfer_files_are_validated(tmp_path):
    wrong = tmp_path / "wrong.json"
    wrong.write_text(json.dumps({"schema": "other", "payloads": {"q": {}}}))
    with pytest.raises(ValueError):
        read_transfer(wrong)
    empty = tmp_path / "empty.json"
    empty.write_text(json.dumps({"schema": "youtube-discovery-transfer-v1", "payloads": {}}))
    with pytest.raises(ValueError):
        read_transfer(empty)
    huge = tmp_path / "huge.json"
    huge.write_bytes(b" " * (MAX_TRANSFER_BYTES + 1))
    with pytest.raises(ValueError):
        read_transfer(huge)


def test_mainland_servers_skip_youtube_sources():
    sources = [{"provider": "apple"}, {"provider": "youtube"}, {"provider": "editorial"}]
    assert select_sources(sources, editorial_only=False, no_youtube=True) == [
        {"provider": "apple"},
        {"provider": "editorial"},
    ]
    assert select_sources(sources, editorial_only=True, no_youtube=False) == [
        {"provider": "editorial"}
    ]


def test_collection_keeps_only_the_fields_the_import_reads():
    heavy = {**_video("abc12345678", "节目"), "formats": [{"url": "x" * 1000}] * 50,
             "subtitles": {"en": ["..."]}, "thumbnails": [{"url": "a"}, {"url": "b"}]}  # fmt: skip
    data = collect_youtube_payloads(
        ("q",), scope="global", results_per_query=1, limit=1,
        extractor=lambda query, limit: {"entries": [heavy]},
    )  # fmt: skip
    (entry,) = data["payloads"]["q"]["result"]["entries"]
    assert "formats" not in entry and "subtitles" not in entry
    assert entry["id"] == "abc12345678" and entry["duration"] == 1800
