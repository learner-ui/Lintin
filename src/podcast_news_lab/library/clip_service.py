"""Application service for Clip media lifecycle and list membership."""

from __future__ import annotations

import os
import shutil
import subprocess
import uuid
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id, without_owner
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import AudioIntegrityError
from podcast_news_lab.library.clip_read_store import ClipReadStore
from podcast_news_lab.library.clip_stream import (
    ClipPlayback,
    ClipSourceInvalid,
    ClipSourceTemporaryError,
    ClipSourceUnavailable,
    StreamedClipMedia,
)
from podcast_news_lab.library.clip_summary_contracts import summary_source
from podcast_news_lab.library.clip_summary_store import ClipSummaryStore
from podcast_news_lab.library.list_identity_store import ListIdentityStore


class ClipError(Exception):
    """Base error carrying the HTTP-compatible status and safe detail."""

    status_code = 500

    def __init__(self, detail: str) -> None:
        self.detail = detail
        super().__init__(detail)


class ClipBadRequest(ClipError):
    status_code = 400


class ClipNotFound(ClipError):
    status_code = 404


class ClipUnprocessable(ClipError):
    status_code = 422


class ClipUnavailable(ClipError):
    status_code = 503


class ClipCreationFailed(ClipError):
    status_code = 500


class ClipService:
    """Own Clip validation, ffmpeg lifecycle, persistence, and memberships."""

    def __init__(
        self,
        database: Database,
        data_root: Path,
        *,
        artifact_loader: Callable[[int, str], Mapping[str, Any] | None],
        probe_audio: Callable[[Path], Any],
        now: Callable[[], str],
        transcript_loader: Callable[[int], dict[str, Any]] | None = None,
        streamed: StreamedClipMedia | None = None,
    ) -> None:
        self.database = database
        # Hosted mode: Clips are references cut on playback, never stored audio.
        self.streamed = streamed
        self.data_root = data_root
        self.artifact_loader = artifact_loader
        self.probe_audio = probe_audio
        self.now = now
        self.transcript_loader = transcript_loader

    def detail(self, clip_id: str) -> dict[str, Any]:
        with self.database.connect() as connection:
            rows = ClipReadStore.read(connection, clip_id=clip_id, limit=1)
        if not rows:
            raise ClipNotFound("Clip not found")
        clip = rows[0]
        context = self.transcript_loader(clip["episode_id"]) if self.transcript_loader else {}
        selected = [
            item
            for item in context.get("sentences", [])
            if float(item["end_seconds"]) > clip["start_seconds"]
            and float(item["start_seconds"]) < clip["end_seconds"]
        ]
        sentences = [
            {
                key: item.get(key)
                for key in ("id", "start_seconds", "end_seconds", "speaker", "text")
            }
            for item in selected
        ]
        # Only this clip's persisted derivative; reads never invoke a provider.
        _, fingerprint = summary_source({**clip, "sentences": sentences})
        derived = ClipSummaryStore(self.database).read(clip_id)
        summary = (
            derived["summary"]
            if (
                derived
                and derived["status"] == "SUCCEEDED"
                and derived["input_sha256"] == fingerprint
            )
            else None
        )
        return {
            **{key: value for key, value in clip.items() if key not in ("path", "error_message")},
            "sentences": sentences,
            # Display-only metadata must not change summary evidence or its fingerprint.
            "paragraph_ids": [item.get("paragraph_id") for item in selected],
            "source_layer": context.get("source_layer", "raw"),
            "summary": summary,
            "summary_status": derived["status"] if derived else "NOT_STARTED",
        }

    def create(
        self,
        *,
        episode_id: int,
        start_seconds: float,
        end_seconds: float,
        title: str,
    ) -> dict[str, Any]:
        if end_seconds <= start_seconds:
            raise ClipBadRequest("Clip end must be after start")
        if end_seconds - start_seconds > 600:
            raise ClipBadRequest("A clip may not exceed 10 minutes")
        if self.streamed is not None:
            return self._create_reference(episode_id, start_seconds, end_seconds, title)
        audio = self.artifact_loader(episode_id, "audio")
        if audio is None:
            raise ClipNotFound("Audio is not available")
        audio_path = Path(str(audio["path"])).resolve()
        if not audio_path.is_file():
            raise ClipNotFound("Audio file is missing")
        try:
            source_probe = self.probe_audio(audio_path)
        except AudioIntegrityError as exc:
            raise ClipUnprocessable("Audio file cannot be decoded") from exc
        if start_seconds >= source_probe.duration_seconds:
            raise ClipBadRequest("Clip start is outside the audio")
        if end_seconds > source_probe.duration_seconds + 0.05:
            raise ClipBadRequest("Clip end is outside the audio")

        clip_id = uuid.uuid4().hex
        clips_dir = self.data_root / "clips"
        clips_dir.mkdir(parents=True, exist_ok=True)
        output = clips_dir / f"{episode_id}-{clip_id}.m4a"
        ffmpeg_binary = os.getenv("PNLAB_FFMPEG_BINARY") or shutil.which("ffmpeg") or "ffmpeg"
        command = [
            ffmpeg_binary,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{start_seconds:.3f}",
            "-t",
            f"{end_seconds - start_seconds:.3f}",
            "-i",
            str(audio_path),
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
            "-y",
            str(output),
        ]
        try:
            completed = subprocess.run(command, capture_output=True, text=True, check=False)
        except OSError as exc:
            output.unlink(missing_ok=True)
            raise ClipUnavailable("ffmpeg is not available") from exc
        if completed.returncode != 0:
            output.unlink(missing_ok=True)
            raise ClipCreationFailed(completed.stderr[-1000:] or "Clip creation failed")
        try:
            self.probe_audio(output)
        except AudioIntegrityError as exc:
            output.unlink(missing_ok=True)
            raise ClipCreationFailed("Created Clip could not be decoded") from exc
        with self.database.connect() as connection:
            connection.execute(
                """
                INSERT INTO clips(
                    id, user_id, episode_id, start_seconds, end_seconds, title,
                    path, status, created_at, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    clip_id,
                    current_user_id(),
                    episode_id,
                    start_seconds,
                    end_seconds,
                    title,
                    str(output),
                    "SUCCEEDED",
                    self.now(),
                    None,
                ),
            )
            row = connection.execute("SELECT * FROM clips WHERE id=?", (clip_id,)).fetchone()
        assert row is not None
        return without_owner(row)

    def _create_reference(
        self, episode_id: int, start_seconds: float, end_seconds: float, title: str
    ) -> dict[str, Any]:
        assert self.streamed is not None
        try:
            self.streamed.validate(episode_id, start_seconds, end_seconds)
        except ClipSourceUnavailable as exc:
            raise ClipNotFound(str(exc)) from exc
        except ClipSourceInvalid as exc:
            raise ClipBadRequest(str(exc)) from exc
        except (ClipSourceTemporaryError, OSError, subprocess.TimeoutExpired) as exc:
            raise ClipUnavailable("Audio source could not be checked") from exc
        clip_id = uuid.uuid4().hex
        with self.database.connect() as connection:
            connection.execute(
                """
                INSERT INTO clips(
                    id, user_id, episode_id, start_seconds, end_seconds, title,
                    path, status, created_at, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, '', 'SUCCEEDED', ?, NULL)
                """,
                (clip_id, current_user_id(), episode_id, start_seconds, end_seconds, title,
                 self.now()),
            )  # fmt: skip
            row = connection.execute("SELECT * FROM clips WHERE id=?", (clip_id,)).fetchone()
        assert row is not None
        return without_owner(row)

    def audio_stream(self, clip_id: str) -> ClipPlayback | None:
        """Byte iterator for a reference Clip, or None when it owns a stored file."""
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM clips WHERE id=? AND user_id=?", (clip_id, current_user_id())
            ).fetchone()
        if row is None:
            raise ClipNotFound("Clip not found")
        if row["path"] or self.streamed is None:
            return None
        try:
            return ClipPlayback(
                self.streamed.stream(
                    int(row["episode_id"]), float(row["start_seconds"]), float(row["end_seconds"])
                )
            )
        except ClipSourceUnavailable as exc:
            raise ClipNotFound(str(exc)) from exc
        except ClipSourceInvalid as exc:
            raise ClipUnprocessable(str(exc)) from exc
        except (ClipSourceTemporaryError, OSError, subprocess.TimeoutExpired) as exc:
            raise ClipUnavailable("Audio source is temporarily unavailable") from exc

    def list(self, *, limit: int) -> list[dict[str, Any]]:
        return ClipReadStore(self.database).list(limit=limit)

    def add_to_list(self, list_id: int, clip_id: str) -> dict[str, Any]:
        with self.database.connect() as connection:
            ListIdentityStore.require_kind(connection, "clips", list_id=list_id)
            item = connection.execute(
                "SELECT id, name FROM user_lists WHERE id=? AND user_id=?",
                (list_id, current_user_id()),
            ).fetchone()
            if item is None:
                raise ClipNotFound("List not found")
            clip = connection.execute(
                "SELECT id FROM clips WHERE id=? AND user_id=?", (clip_id, current_user_id())
            ).fetchone()
            if clip is None:
                raise ClipNotFound("Clip not found")
            timestamp = self.now()
            connection.execute(
                """
                INSERT INTO clip_list_memberships(clip_id, list_id, created_at, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(clip_id) DO UPDATE SET
                    list_id=excluded.list_id,
                    updated_at=excluded.updated_at
                """,
                (clip_id, list_id, timestamp, timestamp),
            )
            connection.execute(
                "UPDATE user_lists SET updated_at=? WHERE id=?", (timestamp, list_id)
            )
        return {"clip_id": clip_id, "list_id": list_id, "list_name": item["name"]}

    def remove_from_list(self, clip_id: str) -> dict[str, Any]:
        with self.database.connect() as connection:
            if (
                connection.execute(
                    "SELECT id FROM clips WHERE id=? AND user_id=?", (clip_id, current_user_id())
                ).fetchone()
                is None
            ):
                raise ClipNotFound("Clip not found")
            connection.execute("DELETE FROM clip_list_memberships WHERE clip_id=?", (clip_id,))
        return {"clip_id": clip_id, "list_id": None, "list_name": None}

    def delete(self, clip_id: str) -> dict[str, str]:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM clips WHERE id=? AND user_id=?", (clip_id, current_user_id())
            ).fetchone()
            if row is None:
                raise ClipNotFound("Clip not found")
            connection.execute("DELETE FROM clips WHERE id=?", (clip_id,))
        if row["path"]:
            path = Path(str(row["path"])).resolve()
            clips_root = (self.data_root / "clips").resolve()
            if path.is_relative_to(clips_root):
                path.unlink(missing_ok=True)
        return {"deleted": clip_id}

    def audio_path(self, clip_id: str) -> Path:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM clips WHERE id=? AND user_id=?", (clip_id, current_user_id())
            ).fetchone()
        if row is None:
            raise ClipNotFound("Clip not found")
        path = Path(str(row["path"])).resolve()
        if not path.is_file():
            raise ClipNotFound("Clip file is missing")
        return path
