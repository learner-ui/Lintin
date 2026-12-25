"""Explicitly opted-in, revocable access to one clip's bounded content."""

import secrets

from podcast_news_lab.db import now_iso
from podcast_news_lab.library.clip_service import ClipService
from podcast_news_lab.library.share_store import LibraryShareStore


class ClipShareService:
    def __init__(self, store: LibraryShareStore, clips: ClipService) -> None:
        self.store = store
        self.clips = clips

    @staticmethod
    def _state(token: str | None) -> dict:
        return {"enabled": token is not None, "path": f"/share/clips/{token}" if token else None}

    def state(self, clip_id: str) -> dict:
        return self._state(self.store.state(clip_id))

    def update(self, clip_id: str, enabled: bool) -> dict:
        token = secrets.token_urlsafe(24) if enabled else None
        return self._state(self.store.update(clip_id, token, now_iso()))

    def read(self, token: str) -> dict:
        item = self.clips.detail(str(self.store.resolve(token)))
        # Explicit opt-in covers this clip only, never list membership or the whole episode.
        fields = (
            "title",
            "episode_title",
            "podcast_title",
            "episode_image_url",
            "podcast_image_url",
            "start_seconds",
            "end_seconds",
            "summary",
        )
        result = {field: item.get(field) for field in fields}
        result["sentences"] = [
            {key: sentence.get(key) for key in ("text", "speaker", "start_seconds", "end_seconds")}
            for sentence in item.get("sentences", [])
        ]
        return result
