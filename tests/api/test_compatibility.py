from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import HTTPException

from podcast_news_lab.api.compatibility import EpisodePersistenceCompatibility
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.persistence import EpisodePersistence


def test_episode_persistence_compatibility_preserves_http_not_found_mapping(
    tmp_path: Path,
) -> None:
    database = Database(tmp_path / "compatibility.sqlite3")
    database.migrate()
    boundary = EpisodePersistenceCompatibility(
        EpisodePersistence(database, tmp_path / "data")
    )

    with pytest.raises(HTTPException) as episode_error:
        boundary.episode_row(999)
    assert (episode_error.value.status_code, episode_error.value.detail) == (
        404,
        "Episode not found",
    )

    with pytest.raises(HTTPException) as transcript_error:
        boundary.corrected_path(999)
    assert (transcript_error.value.status_code, transcript_error.value.detail) == (
        404,
        "Corrected transcript is not available",
    )
