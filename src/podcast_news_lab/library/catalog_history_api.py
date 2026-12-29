"""History metadata requests and local-only capability status."""

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from podcast_news_lab.library.catalog_history_service import CatalogHistoryService
from podcast_news_lab.library.catalog_history_store import HistoryBusy


class HistoryRequest(BaseModel):
    request_key: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")


class HistoryStatus(BaseModel):
    status: str
    has_more: bool


class HistoryResult(HistoryStatus):
    added: int


def create_catalog_history_router(service: CatalogHistoryService) -> APIRouter:
    router = APIRouter()

    @router.get("/api/podcasts/{podcast_id:int}/catalog-history", response_model=HistoryStatus)
    def status(podcast_id: int):
        try:
            return service.status(podcast_id)
        except LookupError as error:
            raise HTTPException(404, "Podcast not found") from error

    @router.post("/api/podcasts/{podcast_id:int}/catalog-history", response_model=HistoryResult)
    def load(podcast_id: int, request: HistoryRequest):
        try:
            return service.load(podcast_id, request.request_key)
        except LookupError as error:
            raise HTTPException(404, "Podcast not found") from error
        except HistoryBusy as error:
            raise HTTPException(409, str(error)) from error
        except (ValueError, RuntimeError, OSError, httpx.HTTPError) as error:
            raise HTTPException(502, "历史来源暂不可用，请重试。已有节目已保留。") from error

    return router
