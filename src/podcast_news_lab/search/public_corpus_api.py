from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from podcast_news_lab.accounts.actor import current_actor
from podcast_news_lab.accounts.api import require_admin
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.pipelines.public_feed_sync import (
    PublicFeedSyncOutcome,
    PublicFeedSyncService,
)
from podcast_news_lab.search.public_feed_store import PublicFeedSource


class RegisterPublicFeedRequest(BaseModel):
    source_url: str = Field(min_length=1, max_length=2048)


class UpdatePublicFeedRequest(BaseModel):
    enabled: bool


class SyncPublicFeedRequest(BaseModel):
    metadata_limit: int = Field(default=20, ge=1, le=100)


class SyncDuePublicFeedsRequest(BaseModel):
    metadata_limit: int = Field(default=20, ge=1, le=100)
    source_limit: int = Field(default=10, ge=1, le=50)


def _source_payload(source: PublicFeedSource) -> dict[str, object]:
    return asdict(source)


def _outcome_payload(outcome: PublicFeedSyncOutcome) -> dict[str, object]:
    return {
        "result": outcome.result,
        "source": _source_payload(outcome.source),
        "catalog": asdict(outcome.catalog) if outcome.catalog is not None else None,
        "error": outcome.error,
    }


def create_public_corpus_router(
    database: Database,
    config: AppConfig,
    *,
    service: PublicFeedSyncService | None = None,
    hosted: bool = False,
) -> APIRouter:
    def _require_corpus_admin(request: Request) -> None:
        if hosted or current_actor().hosted:
            require_admin(request)

    router = APIRouter(
        prefix="/api/public-corpus",
        tags=["public-corpus"],
        dependencies=[Depends(_require_corpus_admin)],
    )
    sync_service = service or PublicFeedSyncService(database, config)
    store = sync_service.store

    @router.get("/feeds")
    def list_feeds() -> list[dict[str, object]]:
        return [_source_payload(source) for source in store.list()]

    @router.post("/feeds", status_code=201)
    def register_feed(request: RegisterPublicFeedRequest) -> dict[str, object]:
        try:
            source = sync_service.register(request.source_url)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return _source_payload(source)

    @router.patch("/feeds/{source_id:int}")
    def update_feed(
        source_id: int, request: UpdatePublicFeedRequest
    ) -> dict[str, object]:
        try:
            source = store.set_enabled(source_id, enabled=request.enabled)
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        return _source_payload(source)

    @router.post("/feeds/{source_id:int}/sync")
    def sync_feed(
        source_id: int, request: SyncPublicFeedRequest
    ) -> dict[str, object]:
        try:
            outcome = sync_service.sync(
                source_id,
                metadata_limit=request.metadata_limit,
                force=True,
                processing_policy="metadata_only",
            )
        except ValueError as exc:
            raise HTTPException(404, str(exc)) from exc
        return _outcome_payload(outcome)

    @router.post("/feeds/sync-due")
    def sync_due(request: SyncDuePublicFeedsRequest) -> dict[str, object]:
        outcomes = sync_service.sync_due(
            metadata_limit=request.metadata_limit,
            source_limit=request.source_limit,
        )
        return {
            "count": len(outcomes),
            "results": [_outcome_payload(outcome) for outcome in outcomes],
        }

    return router
