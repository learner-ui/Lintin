from __future__ import annotations

from pathlib import Path

from podcast_news_lab.ask.legacy_citation_store import LegacyCitationStore
from podcast_news_lab.db import Database
from tests.api.support import seeded_client


def test_legacy_citation_store_owns_segment_and_artifact_reads(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    try:
        store = LegacyCitationStore(Database(tmp_path / "library.sqlite3"))

        segments = store.search_segments("国际足联", limit=5)
        assert len(segments) == 1
        assert segments[0]["episode_id"] == 1

        window = store.segment_window(1, window_start=0, window_end=30)
        assert len(window) == 1
        assert window[0]["text"].startswith("国际足联")

        artifacts = store.corrected_artifacts(episode_id=1)
        assert len(artifacts) == 1
        assert artifacts[0]["path"].endswith("1.corrected.md")
    finally:
        client.close()
