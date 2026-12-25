"""Application service for local audio uploads."""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Protocol

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.uploads.quota import UploadQuota, UploadUsage
from podcast_news_lab.uploads.store import UploadStore

MAX_LOCAL_UPLOAD_BYTES = 500 * 1024 * 1024
SUPPORTED_AUDIO_SUFFIXES = frozenset({".mp3", ".m4a", ".mp4", ".wav", ".aac", ".flac", ".ogg"})


class ReadableUpload(Protocol):
    def read(self, size: int = -1) -> bytes: ...


class UploadError(Exception):
    """Base error carrying an HTTP-compatible status and safe detail."""

    status_code = 500

    def __init__(self, detail: str) -> None:
        self.detail = detail
        super().__init__(detail)


class UnsupportedAudioFormat(UploadError):
    status_code = 400


class UploadTitleRequired(UploadError):
    status_code = 400


class UploadQuotaExceeded(UploadError):
    status_code = 413


def _mb(value: int) -> str:
    return f"{value / 1024 / 1024:.0f} MB" if value >= 1024 * 1024 else f"{value / 1024:.0f} KB"


def _quota_message(usage: UploadUsage) -> str:
    assert usage.limit_bytes is not None
    return (
        f"上传空间不足：已用 {_mb(usage.used_bytes)}，共 {_mb(usage.limit_bytes)}。"
        "删除旧上传后再试。"
    )


class UploadNotFound(UploadError):
    status_code = 404


class EmptyUpload(UploadError):
    status_code = 400


class UploadTooLarge(UploadError):
    status_code = 413


class UploadAudioService:
    """Persist a bounded local upload and enqueue its import job."""

    def __init__(
        self,
        data_root: Path,
        *,
        project_root: Path,
        launch_job: Callable[..., str],
        quota: UploadQuota | None = None,
        store: UploadStore | None = None,
        retention_days: int | None = None,
    ) -> None:
        self.data_root = data_root.resolve()
        self.project_root = project_root.resolve()
        self.launch_job = launch_job
        # Hosted mode only: uploads live in each user's private, size-limited space.
        self.quota = quota
        self.store = store
        # Hosted: uploaded audio is kept this long; transcripts and AI results stay (ADR 0002).
        self.retention_days = retention_days

    def upload(
        self,
        *,
        filename: str | None,
        file: ReadableUpload,
        title: str | None,
        description: str,
        keywords: str,
        speakers: str,
    ) -> dict[str, Any]:
        source_name = filename or "upload.m4a"
        suffix = Path(source_name).suffix.lower()
        if suffix not in SUPPORTED_AUDIO_SUFFIXES:
            raise UnsupportedAudioFormat("Unsupported audio format")
        safe_name = re.sub(r"[^A-Za-z0-9._-]+", "-", Path(source_name).name)
        episode_title = (title or Path(source_name).stem).strip()
        if not episode_title:
            raise UploadTitleRequired("Audio title is required")

        uploads_root = (self.data_root / "uploads").resolve()
        uploads_root.mkdir(parents=True, exist_ok=True)
        path = (uploads_root / f"{uuid.uuid4().hex}-{safe_name}").resolve()
        if not path.is_relative_to(uploads_root):
            raise UploadError("Upload path is outside the managed data root")

        usage = self.quota.usage(current_user_id()) if self.quota is not None else None
        remaining = usage.remaining_bytes if usage is not None else None
        if remaining is not None and remaining <= 0:
            raise UploadQuotaExceeded(_quota_message(usage))
        size = 0
        try:
            with path.open("wb") as handle:
                while chunk := file.read(1024 * 1024):
                    size += len(chunk)
                    if size > MAX_LOCAL_UPLOAD_BYTES:
                        raise UploadTooLarge("Audio file exceeds the 500 MB local limit")
                    if remaining is not None and size > remaining:
                        raise UploadQuotaExceeded(_quota_message(usage))
                    handle.write(chunk)
        except Exception:
            path.unlink(missing_ok=True)
            raise
        if size == 0:
            path.unlink(missing_ok=True)
            raise EmptyUpload("Uploaded file is empty")

        job_id = self.launch_job(
            kind="IMPORT_LOCAL_AUDIO",
            command=[
                str(self.project_root / ".venv" / "bin" / "python"),
                "scripts/import_local_episode.py",
                str(path),
                "--title",
                episode_title,
                "--description",
                description.strip(),
                "--keywords",
                keywords.strip(),
                "--speakers",
                speakers.strip(),
            ],
        )
        return {"job_id": job_id, "status": "PENDING", "path": str(path)}

    def usage(self) -> dict[str, int | None]:
        if self.quota is None:
            return {"used_bytes": None, "limit_bytes": None, "retention_days": None}
        usage = self.quota.usage(current_user_id())
        return {
            "used_bytes": usage.used_bytes,
            "limit_bytes": usage.limit_bytes,
            "retention_days": self.retention_days,
        }

    def expire(self, *, retention_days: int, now: datetime) -> list[int]:
        """Delete uploaded audio older than the retention period; keep everything else."""
        if self.store is None:
            return []
        uploads_root = (self.data_root / "uploads").resolve()
        cutoff = (now - timedelta(days=retention_days)).isoformat()
        expired = []
        for episode_id, value in self.store.expired_audio(cutoff):
            path = Path(value).resolve()
            if not path.is_relative_to(uploads_root):
                continue
            path.unlink(missing_ok=True)
            self.store.mark_audio_expired(episode_id)
            expired.append(episode_id)
        return expired

    def delete(self, episode_id: int) -> dict[str, bool]:
        if self.store is None:
            raise UploadNotFound("Upload deletion is not available")
        paths = self.store.release(episode_id, current_user_id())
        if paths is None:
            raise UploadNotFound("Upload not found")
        for value in paths:
            path = Path(value).resolve()
            # Only files inside the managed data root are ever removed.
            if path.is_relative_to(self.data_root):
                path.unlink(missing_ok=True)
        return {"deleted": True, "episode_deleted": bool(paths)}
