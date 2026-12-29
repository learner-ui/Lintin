"""Hosted Clips store no audio (ADR 0001): validate against the source, cut on playback.

The source is the episode's local file while one exists (for example during processing),
otherwise the publisher's original address. Nothing is written to disk.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path
from typing import Any

import httpx

from podcast_news_lab.network import OutboundURLRejected, resolve_outbound_url

CHUNK_BYTES = 64 * 1024
REMOTE_PROTOCOL_WHITELIST = "http,https,tls,tcp"


class ClipSourceUnavailable(LookupError):
    pass


class ClipSourceInvalid(ValueError):
    pass


def _binary(name: str, env_name: str) -> str:
    return os.getenv(env_name) or shutil.which(name) or name


def _is_remote_url(source: str) -> bool:
    return bool(re.match(r"^https?://", source, re.IGNORECASE))


def _protocol_args(source: str) -> list[str]:
    if _is_remote_url(source):
        return ["-protocol_whitelist", REMOTE_PROTOCOL_WHITELIST]
    return []


class StreamedClipMedia:
    def __init__(
        self,
        *,
        artifact_loader: Callable[[int, str], Mapping[str, Any] | None],
        episode_loader: Callable[[int], Mapping[str, Any]],
        run: Callable[..., subprocess.CompletedProcess] = subprocess.run,
        url_resolver: Callable[[str], str] = resolve_outbound_url,
    ) -> None:
        self.artifact_loader = artifact_loader
        self.episode_loader = episode_loader
        self.run = run
        self.url_resolver = url_resolver
        self.ffmpeg = _binary("ffmpeg", "PNLAB_FFMPEG_BINARY")
        self.ffprobe = _binary("ffprobe", "PNLAB_FFPROBE_BINARY")

    def source(self, episode_id: int) -> str:
        audio = self.artifact_loader(episode_id, "audio")
        if audio is not None and audio["status"] == "succeeded" and audio["path"]:
            path = Path(str(audio["path"])).resolve()
            if path.is_file():
                return str(path)
        url = str(self.episode_loader(episode_id)["enclosure_url"] or "").strip()
        if _is_remote_url(url):
            try:
                return self.url_resolver(url)
            except (OutboundURLRejected, ValueError, OSError, httpx.HTTPError) as exc:
                raise ClipSourceUnavailable(
                    "服务器不保留音频，此单集没有可用于片段的公开网络地址。"
                ) from exc
        raise ClipSourceUnavailable("服务器不保留音频，此单集没有可用于片段的原始地址。")

    def validate(self, episode_id: int, start: float, end: float) -> None:
        source = self.source(episode_id)
        protocol_args = _protocol_args(source)
        probe = self.run(
            [self.ffprobe, "-v", "error", *protocol_args, "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", source],
            capture_output=True, text=True, timeout=30, check=False,
        )  # fmt: skip
        try:
            duration = float(probe.stdout.strip())
        except ValueError as exc:
            raise ClipSourceInvalid("Audio cannot be decoded") from exc
        if start >= duration:
            raise ClipSourceInvalid("Clip start is outside the audio")
        if end > duration + 0.05:
            raise ClipSourceInvalid("Clip end is outside the audio")
        # Decode the exact range once so a stored Clip is known to play.
        decoded = self.run(
            [self.ffmpeg, "-nostdin", "-v", "error", *protocol_args, "-ss", f"{start:.3f}",
             "-t", f"{end - start:.3f}", "-i", source, "-vn", "-f", "null", "-"],
            capture_output=True, text=True, timeout=180, check=False,
        )  # fmt: skip
        if decoded.returncode != 0:
            raise ClipSourceInvalid("Clip range could not be decoded")

    def stream(self, episode_id: int, start: float, end: float) -> Iterator[bytes]:
        source = self.source(episode_id)
        protocol_args = _protocol_args(source)
        process = subprocess.Popen(
            [self.ffmpeg, "-nostdin", "-v", "error", *protocol_args, "-ss", f"{start:.3f}",
             "-t", f"{end - start:.3f}", "-i", source, "-vn", "-c:a", "aac",
             "-b:a", "128k", "-f", "adts", "pipe:1"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )  # fmt: skip
        assert process.stdout is not None
        try:
            while chunk := process.stdout.read(CHUNK_BYTES):
                yield chunk
        finally:
            process.kill()
            process.wait()
