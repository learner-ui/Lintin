"""Visibility and reading admission for account-owned episode state."""

from collections.abc import Callable, Mapping
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.state_store import EpisodeStateStore


class EpisodeNotReadable(ValueError):
    """A read mutation requires usable episode knowledge."""


class EpisodeStateService:
    def __init__(
        self,
        database: Database,
        *,
        episode_loader: Callable[[int], Mapping[str, Any]],
        reading_ready: Callable[[int], bool] | None = None,
    ) -> None:
        self.store = EpisodeStateStore(database)
        self.episode_loader = episode_loader
        self.reading_ready = reading_ready

    def can_read(self, episode_id: int) -> bool:
        return self.reading_ready is not None and self.reading_ready(episode_id)

    def get(self, episode_id: int) -> dict[str, Any]:
        self.episode_loader(episode_id)
        return self.store.get(episode_id)

    def update(self, episode_id: int, **changes: Any) -> dict[str, Any]:
        self.episode_loader(episode_id)
        if changes.get("is_read") is True and not self.can_read(episode_id):
            raise EpisodeNotReadable("Episode knowledge is not ready for reading")
        return self.store.update(episode_id, **changes)

    def start(self, episode_id: int, **request: Any) -> dict[str, Any]:
        self.episode_loader(episode_id)
        return self.store.start(episode_id, **request)

    def advance(self, episode_id: int, **request: Any) -> dict[str, Any]:
        self.episode_loader(episode_id)
        return self.store.advance(episode_id, **request)
