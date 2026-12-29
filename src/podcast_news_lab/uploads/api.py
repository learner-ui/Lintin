"""FastAPI boundary for local audio uploads."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from podcast_news_lab.uploads.service import UploadAudioService, UploadError


def create_upload_router(
    service: UploadAudioService,
    *,
    episode_dependencies: Sequence[Any] = (),
) -> APIRouter:
    router = APIRouter()
    ep_deps = list(episode_dependencies)

    @router.post("/api/uploads")
    def upload_audio(
        file: Annotated[UploadFile, File(...)],
        title: Annotated[str | None, Form(max_length=200)] = None,
        description: Annotated[str, Form(max_length=5000)] = "",
        keywords: Annotated[str, Form(max_length=1000)] = "",
        speakers: Annotated[str, Form(max_length=1000)] = "",
    ) -> dict[str, Any]:
        try:
            return service.upload(
                filename=file.filename,
                file=file.file,
                title=title,
                description=description,
                keywords=keywords,
                speakers=speakers,
            )
        except UploadError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc

    @router.get("/api/uploads/usage")
    def upload_usage() -> dict[str, int | None]:  # used, limit, retention_days
        return service.usage()

    @router.delete("/api/uploads/{episode_id:int}", dependencies=ep_deps)
    def delete_upload(episode_id: int) -> dict[str, bool]:
        try:
            return service.delete(episode_id)
        except UploadError as exc:
            raise HTTPException(exc.status_code, exc.detail) from exc

    return router
