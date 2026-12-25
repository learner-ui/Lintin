from __future__ import annotations

import json
from typing import Any

from podcast_news_lab.discovery.contracts import DiscoveryEpisode
from podcast_news_lab.feeds.external import youtube_video_id
from podcast_news_lab.presentation import plain_text, truncate_text


def categories(value: object) -> tuple[str, ...]:
    """Decode the stored category list without letting malformed data escape."""
    try:
        decoded = json.loads(str(value or "[]"))
    except json.JSONDecodeError:
        return ()
    if not isinstance(decoded, list):
        return ()
    return tuple(str(item).strip() for item in decoded if str(item).strip())


def episode_from_row(
    row: Any,
    *,
    category: str | None = None,
    podcast_rank: int | None = None,
    source_storefront: str | None = None,
    source_rank: int | None = None,
    source_provider: str | None = None,
    source_score: float | None = None,
) -> DiscoveryEpisode:
    """Project one public discovery row into the stable API contract."""
    row_categories = categories(row["categories_json"])
    row_keys = set(row.keys())
    resolved_source_provider = (
        source_provider
        if source_provider is not None
        else (
            str(row["row_source_provider"])
            if "row_source_provider" in row_keys and row["row_source_provider"]
            else None
        )
    )
    resolved_episode_image = (
        str(row["episode_image_url"])
        if "episode_image_url" in row_keys and row["episode_image_url"]
        else None
    )
    if resolved_source_provider == "youtube" and not resolved_episode_image:
        source_url = (
            str(row["row_source_url"])
            if "row_source_url" in row_keys and row["row_source_url"]
            else None
        )
        if video_id := youtube_video_id(source_url):
            resolved_episode_image = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    raw_description = str(row["description"]) if row["description"] else ""
    card_description = (
        truncate_text(plain_text(raw_description), 260) if raw_description else None
    )
    return DiscoveryEpisode(
        id=int(row["id"]),
        podcast_id=int(row["podcast_id"]),
        title=str(row["title"]),
        published_at=str(row["published_at"]),
        description=card_description,
        duration_seconds=(
            float(row["duration_seconds"]) if row["duration_seconds"] is not None else None
        ),
        podcast_title=str(row["podcast_title"]),
        podcast_image_url=(str(row["podcast_image_url"]) if row["podcast_image_url"] else None),
        episode_image_url=resolved_episode_image,
        category=(
            category if category is not None else (row_categories[0] if row_categories else None)
        ),
        podcast_rank=(
            podcast_rank
            if podcast_rank is not None
            else (int(row["podcast_rank"]) if row["podcast_rank"] is not None else None)
        ),
        processing_status=str(row["processing_status"]),
        source_storefront=source_storefront,
        source_rank=source_rank,
        source_provider=resolved_source_provider,
        source_score=source_score,
    )
