import importlib.util
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord

spec = importlib.util.spec_from_file_location(
    "history", Path(__file__).parents[2] / "scripts/backfill_podcast_history.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def fixture():
    podcast = PodcastRecord(
        title="Example",
        author="Author",
        feed_url="https://example.com/original",
        resolved_at=datetime.now(UTC),
    )
    rows = [
        EpisodeRecord(
            episode_key=str(i),
            title=f"No.{i} Title",
            published_at=datetime(2026, 1, 1, tzinfo=UTC) - timedelta(days=i),
            duration_seconds=100,
            enclosure_url=f"https://example.com/{i}.mp3",
            rss_item_hash=str(i),
        )
        for i in range(7)
    ]
    return (
        podcast,
        rows,
        FeedResult(podcast=podcast, episodes=rows, requested_count=500, available_count=7),
    )


def test_verified_history_is_older_unique_and_repeatable():
    podcast, rows, source = fixture()
    existing = [
        row.model_copy(
            update={
                "title": row.title.replace(" Title", " 🎧 Title"),
                "episode_key": f"other:{row.episode_key}",
            }
        )
        for row in rows[:3]
    ]
    selected, anchors = module.select_history(podcast, existing, source)
    assert anchors == 3
    assert [row.episode_key for row in selected] == ["3", "4", "5", "6"]
    assert module.select_history(podcast, existing + selected, source)[0] == []


@pytest.mark.parametrize("change", ["title", "time", "duration", "ambiguous"])
def test_wrong_or_ambiguous_source_rejected(change):
    podcast, rows, source = fixture()
    if change in {"author", "title"}:
        source.podcast = source.podcast.model_copy(update={change: "Another"})
    elif change == "time":
        source.episodes = [
            row.model_copy(update={"published_at": row.published_at + timedelta(hours=1)})
            for row in rows
        ]
    elif change == "duration":
        source.episodes = [row.model_copy(update={"duration_seconds": 120}) for row in rows]
    else:
        source.episodes = rows + rows
    with pytest.raises(ValueError):
        module.select_history(podcast, rows[:3], source)
