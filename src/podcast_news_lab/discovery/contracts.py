from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class DiscoveryPodcast:
    id: int
    title: str
    author: str | None
    image_url: str | None
    feed_url: str
    episode_count: int
    latest_published_at: str | None
    category: str | None
    rank: int
    source_storefront: str | None = None
    source_rank: int | None = None
    source_provider: str | None = None
    source_score: float | None = None


@dataclass(frozen=True)
class DiscoveryEpisode:
    id: int
    podcast_id: int
    title: str
    published_at: str
    description: str | None
    duration_seconds: float | None
    podcast_title: str
    podcast_image_url: str | None
    episode_image_url: str | None
    category: str | None
    podcast_rank: int | None
    processing_status: str
    source_storefront: str | None = None
    source_rank: int | None = None
    source_provider: str | None = None
    source_score: float | None = None


@dataclass(frozen=True)
class DiscoveryCollection:
    id: str
    name: str
    episode_count: int
    episodes: tuple[DiscoveryEpisode, ...]
    description: str | None = None
    image_url: str | None = None
    curator_name: str | None = None
    selection_basis: str = "manual_editorial_v1"


@dataclass(frozen=True)
class DiscoverySourceSnapshot:
    snapshot_id: int
    provider: str
    storefront: str
    generated_at: str
    expires_at: str | None
    item_count: int
    failure_count: int


@dataclass(frozen=True)
class DiscoveryMetadata:
    provider: str | None
    storefront: str | None
    generated_at: str | None
    public_podcast_count: int
    public_episode_count: int
    ranking_basis: dict[str, str]
    storefronts: tuple[str, ...]
    providers: tuple[str, ...]
    source_count: int
    source_snapshots: tuple[DiscoverySourceSnapshot, ...]


@dataclass(frozen=True)
class HomeDiscovery:
    collections: tuple[DiscoveryCollection, ...]
    for_you: tuple[DiscoveryEpisode, ...]
    popular_episodes: tuple[DiscoveryEpisode, ...]
    popular_podcasts: tuple[DiscoveryPodcast, ...]
    latest: tuple[DiscoveryEpisode, ...]
    metadata: DiscoveryMetadata


def as_payload(value: object) -> dict[str, Any]:
    return asdict(value)
