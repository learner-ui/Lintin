"""Hosted mode keeps no audio once processing ends (ADR 0001).

Only audio downloaded into the managed ``audio`` directory is removed; uploads are the
user's private storage (ADR 0002) and stay. The artifact row becomes ``purged`` with its
SHA-256 and size as provenance; playback then uses the publisher's original address and a
later transcription downloads it again.
"""

from __future__ import annotations

import logging
from pathlib import Path

from podcast_news_lab.db import Database

PURGED = "purged"
LOGGER = logging.getLogger(__name__)


class TransientAudioRetention:
    def __init__(self, database: Database, data_root: Path) -> None:
        self.database = database
        self.managed_roots = ((data_root / "audio").resolve(),)

    def release(self, episode_id: int) -> bool:
        artifact = self.database.artifact(episode_id, "audio")
        if artifact is None or artifact["status"] != "succeeded" or not artifact["path"]:
            return False
        path = Path(str(artifact["path"])).resolve()
        if not any(path.is_relative_to(root) for root in self.managed_roots):
            LOGGER.warning("Audio for episode %s is outside managed roots; kept", episode_id)
            return False
        path.unlink(missing_ok=True)
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE artifacts SET status=? WHERE episode_id=? AND kind='audio'",
                (PURGED, episode_id),
            )
        return True
