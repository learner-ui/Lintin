"""FastAPI boundary for user lists and memberships."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, HTTPException

from podcast_news_lab.api.schemas import ListCreate, ListUpdate
from podcast_news_lab.library.list_identity_store import ListKindMismatch
from podcast_news_lab.library.list_service import (
    ListBadRequest,
    ListConflict,
    ListNotFound,
    ListResourceNotFound,
    ListService,
)


def _raise_list_error(exc: Exception) -> None:
    if isinstance(exc, ListKindMismatch):
        raise HTTPException(409, str(exc)) from exc
    if isinstance(exc, ListNotFound):
        raise HTTPException(404, "List not found") from exc
    if isinstance(exc, ListResourceNotFound):
        raise HTTPException(404, f"{exc.resource} not found") from exc
    if isinstance(exc, ListBadRequest):
        raise HTTPException(400, str(exc)) from exc
    if isinstance(exc, ListConflict):
        raise HTTPException(409, "A list with this name already exists") from exc
    raise AssertionError(f"Unsupported list error: {exc}")


def create_list_router(
    service: ListService,
    *,
    episode_dependencies: Sequence[Any] = (),
) -> APIRouter:
    router = APIRouter()
    ep_deps = list(episode_dependencies)

    @router.get("/api/lists")
    def list_collections() -> list[dict[str, Any]]:
        return service.list_all()

    @router.get("/api/lists/{list_id:int}")
    def get_list(list_id: int) -> dict[str, Any]:
        try:
            return service.detail(list_id)
        except (ListNotFound, ListResourceNotFound) as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.post("/api/lists")
    def create_list(request: ListCreate) -> dict[str, Any]:
        try:
            return service.create(
                name=request.name,
                description=request.description,
                kind=request.kind,
                icon=request.icon,
            )
        except (ListBadRequest, ListConflict) as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.put("/api/lists/{list_id:int}")
    def update_list(list_id: int, request: ListUpdate) -> dict[str, Any]:
        try:
            return service.update(
                list_id,
                name=request.name,
                description=request.description,
                icon=request.icon,
            )
        except (ListBadRequest, ListConflict, ListNotFound) as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.put("/api/lists/{list_id:int}/episodes/{episode_id:int}", dependencies=ep_deps)
    def add_list_episode(list_id: int, episode_id: int) -> dict[str, Any]:
        try:
            return service.add_episode(list_id, episode_id)
        except (ListNotFound, ListResourceNotFound, ListKindMismatch) as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.put("/api/lists/{list_id:int}/podcasts/{podcast_id:int}")
    def add_list_podcast(list_id: int, podcast_id: int) -> dict[str, Any]:
        try:
            return service.add_podcast(list_id, podcast_id)
        except (ListNotFound, ListResourceNotFound, ListKindMismatch) as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.delete("/api/podcasts/{podcast_id:int}/list")
    def remove_podcast_list(podcast_id: int) -> dict[str, Any]:
        try:
            return service.remove_podcast(podcast_id)
        except ListResourceNotFound as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.delete("/api/lists/{list_id:int}/episodes/{episode_id:int}", dependencies=ep_deps)
    def remove_list_episode(list_id: int, episode_id: int) -> dict[str, Any]:
        try:
            return service.remove_episode(list_id, episode_id)
        except (ListNotFound, ListResourceNotFound, ListKindMismatch) as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    @router.delete("/api/lists/{list_id:int}")
    def delete_list(list_id: int) -> dict[str, Any]:
        try:
            return service.delete(list_id)
        except ListNotFound as exc:
            _raise_list_error(exc)
        raise AssertionError("unreachable")

    return router
