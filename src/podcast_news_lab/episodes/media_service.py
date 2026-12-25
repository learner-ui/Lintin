"""Application service for episode media selection and transcript exports."""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path


class EpisodeMediaNotFound(FileNotFoundError):
    """Requested media or export does not exist."""

    status_code = 404


class EpisodeMediaBadRequest(ValueError):
    """The requested export kind is not supported."""

    status_code = 400


@dataclass(frozen=True)
class AudioSelection:
    """A local file or remote URL selected for episode playback."""

    path: Path | None = None
    redirect_url: str | None = None


@dataclass(frozen=True)
class ExportSelection:
    """A file export or inline converted payload."""

    path: Path | None = None
    filename: str | None = None
    inline_text: str | None = None
    media_type: str | None = None


class EpisodeMediaService:
    """Resolve episode audio and transcript exports without HTTP dependencies."""

    def __init__(
        self,
        *,
        artifact: Callable[[int, str], Mapping[str, object] | None],
        episode_loader: Callable[[int], Mapping[str, object]],
        artifact_file: Callable[[Mapping[str, object], str], Path],
        corrected_path: Callable[[int], Path],
    ) -> None:
        self.artifact = artifact
        self.episode_loader = episode_loader
        self.artifact_file = artifact_file
        self.corrected_path = corrected_path

    def audio(self, episode_id: int) -> AudioSelection:
        item = self.artifact(episode_id, "audio")
        if item is not None and item["status"] == "succeeded":
            path = Path(str(item["path"])).resolve()
            if path.is_file():
                return AudioSelection(path=path)

        episode = self.episode_loader(episode_id)
        enclosure_url = str(episode["enclosure_url"] or "").strip()
        if not re.match(r"^https?://", enclosure_url, re.IGNORECASE):
            if item is not None and item["status"] == "purged":
                # Hosted uploads expire after their retention period (ADR 0002).
                raise EpisodeMediaNotFound(
                    "上传的音频已超过保存期限并从服务器删除，逐字稿和 AI 结果仍保留。"
                )
            raise EpisodeMediaNotFound("Audio is not available")
        return AudioSelection(redirect_url=enclosure_url)

    def export(self, episode_id: int, kind: str) -> ExportSelection:
        if kind == "markdown":
            path = self.corrected_path(episode_id)
            return ExportSelection(path=path, filename=path.name)
        mapping = {
            "srt": "transcript_srt",
            "vtt": "transcript_srt",
            "json": "transcript_raw",
        }
        artifact_kind = mapping.get(kind)
        if artifact_kind is None:
            raise EpisodeMediaBadRequest("Supported exports: markdown, srt, vtt, json")
        item = self.artifact(episode_id, artifact_kind)
        if item is None:
            raise EpisodeMediaNotFound("Export is not available")
        path = self.artifact_file(item, f"transcripts/{Path(str(item['path'])).name}")
        if kind == "vtt":
            lines = path.read_text(encoding="utf-8").splitlines()
            converted = [line.replace(",", ".") if "-->" in line else line for line in lines]
            return ExportSelection(
                inline_text="WEBVTT\n\n" + "\n".join(converted) + "\n",
                filename=f"episode-{episode_id}.vtt",
                media_type="text/vtt",
            )
        return ExportSelection(path=path, filename=path.name)
