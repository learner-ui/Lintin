"""Collect YouTube discovery metadata on a machine that can reach YouTube and import it
where it cannot (the mainland server, ADR 0002). Only search metadata travels; the
import replays it through the same ``sync_youtube_discovery`` path."""

from __future__ import annotations

import json
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.youtube import (
    YouTubeDiscoveryOutcome,
    YouTubeSearchExtractor,
    _default_search_extractor,
    sync_youtube_discovery,
)

SCHEMA = "youtube-discovery-transfer-v1"
MAX_TRANSFER_BYTES = 20 * 1024 * 1024
# Exactly the fields ``_ingest_search_item`` reads; yt-dlp format and caption lists stay home.
ENTRY_FIELDS = frozenset(
    {
        "id", "title", "url", "webpage_url", "description", "duration", "view_count",
        "timestamp", "release_timestamp", "upload_date", "channel", "channel_id",
        "channel_url", "uploader", "uploader_id", "uploader_url", "thumbnail",
    }
)  # fmt: skip


def _slim(payload: dict[str, Any]) -> dict[str, Any]:
    entries = payload.get("entries")
    items = entries if isinstance(entries, list) else [payload]
    slim = [
        {key: value for key, value in item.items() if key in ENTRY_FIELDS}
        for item in items
        if isinstance(item, dict)
    ]
    for original, kept in zip(items, slim, strict=False):
        thumbnails = original.get("thumbnails") if isinstance(original, dict) else None
        if not kept.get("thumbnail") and isinstance(thumbnails, list) and thumbnails:
            kept["thumbnails"] = thumbnails[-1:]
    return {"entries": slim}


def collect_youtube_payloads(
    queries: tuple[str, ...],
    *,
    scope: str,
    results_per_query: int,
    limit: int,
    extractor: YouTubeSearchExtractor = _default_search_extractor,
) -> dict[str, Any]:
    payloads: dict[str, Any] = {}
    for query in dict.fromkeys(" ".join(q.split()) for q in queries if q.strip()):
        try:
            payloads[query] = {"result": _slim(extractor(query, results_per_query))}
        except Exception as exc:  # noqa: BLE001 - recorded as that query's failure
            payloads[query] = {"error": str(exc)[:1000]}
    return {
        "schema": SCHEMA,
        "collected_at": datetime.now(UTC).isoformat(),
        "scope": scope,
        "results_per_query": results_per_query,
        "limit": limit,
        "payloads": payloads,
    }


def read_transfer(path: Path) -> dict[str, Any]:
    if path.stat().st_size > MAX_TRANSFER_BYTES:
        raise ValueError("YouTube transfer file is too large")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema") != SCHEMA:
        raise ValueError("Not a YouTube discovery transfer file")
    if not isinstance(data.get("payloads"), dict) or not data["payloads"]:
        raise ValueError("YouTube transfer file has no queries")
    return data


def _recorded(payloads: Mapping[str, Any]) -> YouTubeSearchExtractor:
    def extractor(query: str, limit: int) -> dict[str, Any]:
        recorded = payloads.get(query)
        if not isinstance(recorded, dict) or "result" not in recorded:
            error = recorded.get("error") if isinstance(recorded, dict) else None
            raise RuntimeError(error or "query missing from transfer")
        return recorded["result"]

    return extractor


def import_youtube_transfer(database: Database, data: Mapping[str, Any]) -> YouTubeDiscoveryOutcome:
    return sync_youtube_discovery(
        database,
        queries=tuple(data["payloads"]),
        scope=str(data.get("scope") or "global"),
        results_per_query=int(data.get("results_per_query") or 6),
        limit=int(data.get("limit") or 48),
        extractor=_recorded(data["payloads"]),
    )
