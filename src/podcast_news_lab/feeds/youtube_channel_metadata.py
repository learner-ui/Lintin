"""Bounded public watch metadata for an already identified channel collection.

No player formats, audio, cookies from a browser, ASR or model requests. The tab
extractor supplies channel identity/avatar/order; each watch supplies exact dates
and full descriptions, which relative listing dates cannot replace.
"""

from __future__ import annotations

import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from urllib.parse import urlsplit

import httpx


def watch_metadata(html: str, video_id: str, channel_id: str) -> dict:
    match = re.search(r'(?:var\s+|window\[")ytInitialPlayerResponse(?:"\])?\s*=\s*', html)
    if not match:
        raise ValueError("YouTube watch metadata is unavailable")
    root = json.JSONDecoder().raw_decode(html[match.end() :])[0]
    if not isinstance(root, dict):
        raise ValueError("YouTube watch metadata is not an object")
    details = root.get("videoDetails", {})
    if not isinstance(details, dict):
        raise ValueError("YouTube video details are unavailable")
    if details.get("videoId") != video_id or details.get("channelId") != channel_id:
        raise ValueError("YouTube video/channel identity mismatch")
    microformat = root.get("microformat")
    micro = microformat.get("playerMicroformatRenderer") if isinstance(microformat, dict) else None
    if not isinstance(micro, dict):
        raise ValueError("YouTube publication metadata is unavailable")
    date = micro.get("publishDate") or micro.get("uploadDate")
    if not isinstance(date, str):
        raise ValueError("YouTube publication date is unavailable")
    published = datetime.fromisoformat(date.replace("Z", "+00:00"))
    if published.tzinfo is None:
        published = published.replace(tzinfo=UTC)
    thumbnail = details.get("thumbnail")
    thumbnails = thumbnail.get("thumbnails", []) if isinstance(thumbnail, dict) else []
    return {
        "id": video_id,
        "title": details["title"],
        "timestamp": published.timestamp(),
        "description": details.get("shortDescription", ""),
        "duration": float(details["lengthSeconds"]) if details.get("lengthSeconds") else None,
        "thumbnails": thumbnails,
        "channel": details.get("author"),
        "channel_url": f"https://www.youtube.com/channel/{channel_id}",
    }


def enrich_channel(payload: dict, *, offset: int, transport=None) -> dict:
    channel_id = payload.get("channel_id") or payload.get("id")
    if not isinstance(channel_id, str) or not re.fullmatch(r"UC[\w-]{22}", channel_id, re.ASCII):
        raise ValueError("YouTube channel identity is unavailable")
    entries = [item for item in payload.get("entries", []) if isinstance(item, dict)]
    with httpx.Client(
        headers={"User-Agent": "Lintin/1.0", "Cookie": "SOCS=CAE"},
        timeout=20,
        follow_redirects=True,
        transport=transport,
    ) as client:

        def read(item):
            video_id = item.get("id", "")
            if not re.fullmatch(r"[\w-]{11}", video_id, re.ASCII):
                return ValueError("Unsupported item in YouTube video collection")
            try:
                for attempt in range(2):
                    with client.stream(
                        "GET", f"https://www.youtube.com/watch?v={video_id}"
                    ) as response:
                        if response.status_code in {500, 502, 503, 504} and attempt == 0:
                            time.sleep(0.25)
                            continue
                        response.raise_for_status()
                        if urlsplit(str(response.url)).hostname not in {
                            "youtube.com",
                            "www.youtube.com",
                            "m.youtube.com",
                        }:
                            raise ValueError("YouTube redirected away from public metadata")
                        data = bytearray()
                        for chunk in response.iter_bytes():
                            data.extend(chunk)
                            if len(data) > 8 * 1024 * 1024:
                                raise ValueError("YouTube metadata exceeds the size limit")
                        return watch_metadata(
                            data.decode("utf-8", errors="replace"), video_id, channel_id
                        )
            except (ValueError, KeyError, TypeError, httpx.HTTPError) as error:
                return error

        with ThreadPoolExecutor(max_workers=4) as executor:
            results = list(executor.map(read, entries))
    completed = []
    for result in results:
        if isinstance(result, Exception):
            if not completed:
                raise ValueError("YouTube video metadata is temporarily unavailable") from result
            # The persisted offset advances only through this successful prefix.
            # A failed video is retried next time, never silently skipped/exhausted.
            break
        completed.append(result)
    return {
        **payload,
        "entries": completed,
        "playlist_count": max(int(payload.get("playlist_count") or 0), offset + len(entries)),
    }
