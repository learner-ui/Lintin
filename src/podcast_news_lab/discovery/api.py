from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.contracts import as_payload
from podcast_news_lab.discovery.language_store import DiscoveryLanguageStore
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore


def create_discovery_router(database: Database) -> APIRouter:
    router = APIRouter(prefix="/api/discovery", tags=["podcast-discovery"])
    store = SQLiteDiscoveryStore(database)
    languages = DiscoveryLanguageStore(database)

    @router.get("/home")
    def home(
        storefront: str | None = Query(
            default=None,
            min_length=2,
            max_length=32,
            pattern="^[a-z0-9][a-z0-9_-]*$",
        ),
    ):
        return as_payload(store.home(storefront=storefront))

    @router.get("/podcasts")
    def podcasts(
        limit: int = Query(default=100, ge=1, le=100),
        storefront: str | None = Query(
            default=None,
            min_length=2,
            max_length=32,
            pattern="^[a-z0-9][a-z0-9_-]*$",
        ),
        category: str | None = Query(default=None, min_length=1, max_length=80),
        language: str = Query(default="all", pattern="^(all|en|zh|ja|ko)$"),
    ):
        return [
            as_payload(item)
            for item in languages.filter(
                store.popular_podcasts(
                    limit=limit,
                    storefront=storefront,
                    category=category,
                ),
                language,
            )
        ]

    @router.get("/collections")
    def collections(limit: int = Query(default=20, ge=1, le=100)):
        return [
            as_payload(item)
            for item in store.editorial_collections(
                limit=limit,
                episodes_per_collection=100,
            )
        ]

    @router.get("/collections/{collection_id}")
    def collection_detail(collection_id: str):
        item = store.editorial_collection(collection_id=collection_id)
        if item is None:
            raise HTTPException(404, "Collection not found")
        return as_payload(item)

    @router.get("/episodes")
    def episodes(
        kind: str = Query(default="popular", pattern="^(popular|latest)$"),
        limit: int = Query(default=100, ge=1, le=100),
        storefront: str | None = Query(
            default=None,
            min_length=2,
            max_length=32,
            pattern="^[a-z0-9][a-z0-9_-]*$",
        ),
        category: str | None = Query(default=None, min_length=1, max_length=80),
        language: str = Query(default="all", pattern="^(all|en|zh|ja|ko)$"),
    ):
        if kind == "latest":
            results = store.latest_episodes(limit=limit)
        else:
            results = store.popular_episodes(
                limit=limit,
                storefront=storefront,
                category=category,
            )
        return [as_payload(item) for item in languages.filter(results, language)]

    @router.get("/podcasts/{podcast_id:int}/episodes")
    def podcast_episodes(
        podcast_id: int,
        limit: int = Query(default=100, ge=1, le=500),
    ):
        return [
            as_payload(item) for item in store.podcast_episodes(podcast_id=podcast_id, limit=limit)
        ]

    return router
