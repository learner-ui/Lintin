"""HTTP boundary of the guest preview surface.

The router stays thin: input bounds, one service call, error mapping. Every
response is ``no-store`` so a revoked sample or a turned-private episode loses its
public qualification immediately, with no intermediate cache holding stale copies.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse

from podcast_news_lab.accounts.api import require_admin
from podcast_news_lab.public_view.service import (
    SEARCH_MAX_LIMIT,
    PublicLoginRequired,
    PublicNotFound,
    PublicViewService,
)

NO_STORE = {"Cache-Control": "no-store"}


def create_public_router(service: PublicViewService) -> APIRouter:
    router = APIRouter(prefix="/api/public", tags=["public-preview"])

    @router.get("/home")
    def home(
        storefront: str | None = Query(
            default=None, min_length=2, max_length=32, pattern="^[a-z0-9][a-z0-9_-]*$"
        ),
    ) -> Response:
        return Response(
            content=service.home_json(storefront=storefront),
            media_type="application/json",
            headers=NO_STORE,
        )

    @router.get("/samples")
    def samples(response: Response) -> list[dict[str, Any]]:
        response.headers.update(NO_STORE)
        return service.samples()

    @router.get("/sitemap")
    def sitemap(response: Response) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        return service.sitemap()

    @router.get("/config")
    def config(response: Response) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        return service.config()

    @router.get("/search")
    def search(
        response: Response,
        q: str = Query(default="", min_length=0, max_length=100),
        limit: int = Query(default=10, ge=1, le=SEARCH_MAX_LIMIT),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        return service.search(q, limit=limit, offset=offset)

    @router.get("/episodes/{episode_id:int}")
    def episode(episode_id: int, include_related: bool = Query(default=True)) -> Response:
        return Response(
            content=service.episode_json(episode_id, include_related=include_related),
            media_type="application/json",
            headers=NO_STORE,
        )

    @router.get("/episodes/{episode_id:int}/related")
    def related(response: Response, episode_id: int) -> list[dict[str, Any]]:
        response.headers.update(NO_STORE)
        return service.related(episode_id)

    @router.get("/episodes/{episode_id:int}/metadata")
    def metadata(response: Response, episode_id: int) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        return service.metadata(episode_id)

    @router.get("/episodes/{episode_id:int}/translations")
    def translations(response: Response, episode_id: int) -> list[dict[str, Any]]:
        response.headers.update(NO_STORE)
        return service.translations(episode_id)

    @router.get("/podcasts/{podcast_id:int}")
    def podcast(response: Response, podcast_id: int) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        return service.podcast(podcast_id)

    @router.get("/podcasts/{podcast_id:int}/episodes")
    def podcast_episodes(
        response: Response,
        podcast_id: int,
        limit: int = Query(default=100, ge=1, le=100),
        offset: int = Query(default=0, ge=0, le=9900),
        sort: str = Query(default="newest", pattern="^(newest|oldest)$"),
    ) -> list[dict[str, Any]]:
        response.headers.update(NO_STORE)
        return service.podcast_episodes(podcast_id, limit=limit, offset=offset, sort=sort)

    return router


def create_sample_admin_router(service: PublicViewService) -> APIRouter:
    """Admin publication of featured samples; members get 403, guests 401."""

    router = APIRouter(tags=["public-preview-admin"])

    @router.post("/api/admin/public-samples", status_code=201)
    def publish(
        request: Request, response: Response, body: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        admin = require_admin(request)
        raw = body or {}
        try:
            episode_id = int(raw.get("episode_id", 0) or 0)
        except (TypeError, ValueError):
            raise HTTPException(400, "episode_id must be an integer") from None
        note = raw.get("note")
        if episode_id <= 0:
            raise HTTPException(400, "episode_id is required")
        published = service.publish_sample(
            episode_id, published_by=admin.id, note=note if isinstance(note, str) else None
        )
        if not published:
            raise HTTPException(404, "Episode not found or private")
        return {"published": True, "episode_id": episode_id}

    @router.delete("/api/admin/public-samples/{episode_id:int}")
    def revoke(request: Request, response: Response, episode_id: int) -> dict[str, Any]:
        response.headers.update(NO_STORE)
        require_admin(request)
        if not service.revoke_sample(episode_id):
            raise HTTPException(404, "Sample not published")
        return {"published": False, "episode_id": episode_id}

    return router


def public_error_handlers(app: Any) -> None:
    """Map the service's not-found to the shared 404 shape."""

    @app.exception_handler(PublicNotFound)
    async def _not_found(request: Request, exc: PublicNotFound) -> JSONResponse:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status_code, headers=NO_STORE)

    @app.exception_handler(PublicLoginRequired)
    async def _login_required(request: Request, exc: PublicLoginRequired) -> JSONResponse:
        return JSONResponse(
            {"detail": str(exc), "login_required": True}, status_code=401, headers=NO_STORE
        )
