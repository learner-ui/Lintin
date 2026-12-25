"""Local sharing opt-in and a deliberately read-only public projection."""

import secrets

from podcast_news_lab.db import now_iso
from podcast_news_lab.library.list_service import ListService
from podcast_news_lab.library.list_share_store import ListShareStore


class ListShareService:
    def __init__(self, store: ListShareStore, lists: ListService) -> None:
        self.store = store
        self.lists = lists

    @staticmethod
    def _state(token: str | None) -> dict:
        return {"enabled": token is not None, "path": f"/share/lists/{token}" if token else None}

    def state(self, list_id: int) -> dict:
        return self._state(self.store.state(list_id))

    def update(self, list_id: int, enabled: bool) -> dict:
        token = secrets.token_urlsafe(24) if enabled else None
        return self._state(self.store.update(list_id, token, now_iso()))

    def read(self, token: str) -> dict:
        item = self.lists.detail(self.store.resolve(token))
        fields = ("id", "name", "description", "kind", "icon")
        result = {key: item.get(key) for key in fields}
        # Never expose user listening state, filesystem paths, notes, or transcript text.
        allowed = (
            "id",
            "title",
            "podcast_title",
            "episode_title",
            "author",
            "image_url",
            "episode_image_url",
            "podcast_image_url",
            "start_seconds",
            "end_seconds",
        )
        for kind in ("episodes", "podcasts", "clips"):
            result[kind] = [
                {key: row.get(key) for key in allowed if key in row} for row in item.get(kind, [])
            ]
        return result
