"""Bounded metadata-only watch requests; never invoked by a page GET."""

import json
import re
import subprocess
import sys
import time

from podcast_news_lab.feeds.external import youtube_video_id
from podcast_news_lab.feeds.youtube_description_store import YouTubeDescriptionStore


def extract_watch_description(video_id: str) -> str:
    # A subprocess supplies a hard deadline beyond yt-dlp's per-socket timeout.
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "yt_dlp",
            "--ignore-config",
            "--skip-download",
            "--dump-single-json",
            "--no-playlist",
            "--quiet",
            "--no-warnings",
            "--socket-timeout",
            "15",
            "--retries",
            "1",
            "--extractor-retries",
            "1",
            f"https://www.youtube.com/watch?v={video_id}",
        ],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    payload = json.loads(result.stdout)
    if payload.get("id") != video_id or not isinstance(payload.get("description"), str):
        raise ValueError("Watch metadata identity or description missing")
    return payload["description"]


class YouTubeDescriptionRefresh:
    def __init__(
        self,
        store: YouTubeDescriptionStore,
        extractor=extract_watch_description,
        clock=time.time,
        monotonic=time.monotonic,
    ):
        self.store = store
        self.extractor = extractor
        self.clock = clock
        self.monotonic = monotonic

    def tick(self, limit: int = 12, budget_seconds: float = 180):
        results = []
        start = self.monotonic()
        for row in self.store.candidates(self.clock(), min(max(limit, 1), 50)):
            if self.monotonic() - start >= budget_seconds:
                break
            now = self.clock()
            if not self.store.claim(row["id"], now):
                continue
            lease = now + 900
            try:
                video_id = row["episode_key"].removeprefix("youtube:")
                if (
                    not re.fullmatch(r"[a-zA-Z0-9_-]{11}", video_id)
                    or youtube_video_id(row["episode_url"]) != video_id
                ):
                    raise ValueError("Invalid YouTube identity")
                description = self.extractor(video_id)
                if not isinstance(description, str):
                    raise ValueError("Missing description")
                status = self.store.publish(row, description, self.clock(), lease)
            except Exception as exc:  # noqa: BLE001 - isolate source failures; never log URLs/payloads
                self.store.failed(row["id"], exc, self.clock(), lease)
                status = "failed"
            results.append({"episode_id": row["id"], "status": status})
        return results
