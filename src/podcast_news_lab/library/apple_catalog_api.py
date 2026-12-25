"""FastAPI boundary for opening Apple directory results."""

from __future__ import annotations

import logging
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from podcast_news_lab.library.apple_catalog_service import (
    AppleCatalogBadRequest,
    AppleCatalogService,
    AppleCatalogUnavailable,
)

LOGGER = logging.getLogger(__name__)


class AppleCatalogResolveRequest(BaseModel):
    kind: Literal["podcast", "episode"]
    collection_id: str = Field(pattern=r"^[0-9]+$", min_length=1, max_length=32)
    track_id: str | None = Field(default=None, pattern=r"^[0-9]+$", max_length=32)
    country: str = Field(default="cn", pattern=r"^[a-zA-Z]{2}$")

    @model_validator(mode="after")
    def validate_identity(self) -> AppleCatalogResolveRequest:
        if self.kind == "podcast" and self.track_id is not None:
            raise ValueError("podcast resolution does not accept a track ID")
        if self.kind == "episode" and self.track_id is None:
            raise ValueError("episode resolution requires a track ID")
        self.country = self.country.lower()
        return self


def create_apple_catalog_router(service: AppleCatalogService) -> APIRouter:
    router = APIRouter()

    @router.post("/api/apple/catalog/resolve")
    def resolve_catalog(request: AppleCatalogResolveRequest) -> dict[str, object]:
        try:
            return service.resolve(
                kind=request.kind,
                collection_id=request.collection_id,
                track_id=request.track_id,
                country=request.country,
            ).as_payload()
        except AppleCatalogBadRequest as exc:
            raise HTTPException(400, str(exc)) from exc
        except AppleCatalogUnavailable as exc:
            LOGGER.warning(
                "Apple catalog lookup failed for %s/%s: %s",
                request.collection_id,
                request.track_id,
                exc,
            )
            raise HTTPException(
                502, "暂时无法读取这期节目的来源，请稍后重试，或返回搜索打开播客页面。"
            ) from exc

    return router


__all__ = ["AppleCatalogResolveRequest", "create_apple_catalog_router"]
