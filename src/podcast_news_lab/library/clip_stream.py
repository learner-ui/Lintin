"""Hosted Clips store no audio (ADR 0001): validate against the source, cut on playback.

The source is the episode's local file while one exists (for example during processing),
otherwise the publisher's original address. Nothing is written to disk.
"""

from __future__ import annotations

import math
import os
import shutil
import subprocess
from collections.abc import Callable, Generator, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import httpx

from podcast_news_lab.audio.clip_input import clip_input
from podcast_news_lab.audio.publisher import AudioRelayError, AudioSourceMissing
from podcast_news_lab.episodes.detail_service import EpisodeNotFoundError
from podcast_news_lab.network import OutboundURLRejected

CHUNK_BYTES = 64 * 1024
# Self-contained podcast formats only. Never interpret playlists or concat scripts.
_AUDIO_FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,mp3,aac,ogg,flac,wav,matroska,webm,asf,amr,aiff,ac3"


class ClipSourceUnavailable(LookupError):
    pass


class ClipSourceInvalid(ValueError):
    pass


class ClipSourceTemporaryError(Exception):
    pass


def _binary(name: str, env_name: str) -> str:
    return os.getenv(env_name) or shutil.which(name) or name


def _media_env() -> dict[str, str]:
    # Loopback is the only HTTP destination. Never route it to a system proxy.
    return {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}


def _input_options(source: str) -> list[str]:
    options = ["-format_whitelist", _AUDIO_FORMATS, "-protocol_whitelist"]
    if source.startswith("http://127.0.0.1:"):
        return [*options, "http,tcp", "-rw_timeout", "15000000"]
    return [*options, "file"]


def _cut_args(source: str, start: float, end: float) -> list[str]:
    return [
        "-nostdin", "-v", "error", "-xerror", "-abort_on", "empty_output",
        *_input_options(source), "-ss", f"{start:.3f}", "-t", f"{end - start:.3f}",
        "-i", source, "-map", "0:a:0", "-vn",
    ]  # fmt: skip


class ClipPlayback:
    """Start the decoder before HTTP headers are committed, retaining the first bytes."""

    def __init__(self, stream: Generator[bytes, None, None]) -> None:
        self._stream = stream
        self._first = next(stream, b"")
        if not self._first:
            self.close()
            raise ClipSourceInvalid("Clip range could not be decoded")

    def __iter__(self) -> Iterator[bytes]:
        yield self._first
        yield from self._stream

    def close(self) -> None:
        self._stream.close()


class StreamedClipMedia:
    def __init__(
        self,
        *,
        artifact_loader: Callable[[int, str], Mapping[str, Any] | None],
        episode_loader: Callable[[int], Mapping[str, Any]],
        data_root: Path | None = None,
        run: Callable[..., subprocess.CompletedProcess] = subprocess.run,
    ) -> None:
        self.artifact_loader = artifact_loader
        self.episode_loader = episode_loader
        self.audio_roots = (
            tuple(data_root.resolve() / name for name in ("audio", "uploads")) if data_root else ()
        )
        self.run = run
        self.ffmpeg = _binary("ffmpeg", "PNLAB_FFMPEG_BINARY")
        self.ffprobe = _binary("ffprobe", "PNLAB_FFPROBE_BINARY")

    @contextmanager
    def _source(self, episode_id: int) -> Iterator[str]:
        # Check visibility even when a local artifact is still available.
        try:
            episode = self.episode_loader(episode_id)
        except EpisodeNotFoundError as exc:
            raise ClipSourceUnavailable("Episode not found") from exc
        audio = self.artifact_loader(episode_id, "audio")
        if audio is not None and audio["status"] == "succeeded" and audio["path"]:
            path = Path(str(audio["path"])).resolve()
            if any(path.is_relative_to(root) for root in self.audio_roots) and path.is_file():
                yield str(path)
                return
        url = str(episode["enclosure_url"] or "").strip()
        try:
            with clip_input(url) as source:
                yield source
        except (OutboundURLRejected, AudioSourceMissing) as exc:
            raise ClipSourceUnavailable("此单集没有可用于片段的公开音频。") from exc
        except (AudioRelayError, httpx.HTTPError, OSError) as exc:
            raise ClipSourceTemporaryError("音频来源暂时不可用。") from exc

    def validate(self, episode_id: int, start: float, end: float) -> None:
        with self._source(episode_id) as source:
            probe = self.run(
                [self.ffprobe, "-v", "error", *_input_options(source),
                 "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", source],
                capture_output=True, text=True, timeout=30, check=False, env=_media_env(),
            )  # fmt: skip
            try:
                duration = float(probe.stdout.strip())
            except ValueError as exc:
                raise ClipSourceInvalid("Audio cannot be decoded") from exc
            if probe.returncode != 0 or not math.isfinite(duration) or duration <= 0:
                raise ClipSourceInvalid("Audio cannot be decoded")
            if not 0 <= start < duration:
                raise ClipSourceInvalid("Clip start is outside the audio")
            if not start < end <= duration + 0.05:
                raise ClipSourceInvalid("Clip end is outside the audio")
            # Decode the exact range once so a stored Clip is known to play.
            decoded = self.run(
                [self.ffmpeg, *_cut_args(source, start, end), "-f", "null", "-"],
                capture_output=True, text=True, timeout=180, check=False, env=_media_env(),
            )
            if decoded.returncode != 0:
                raise ClipSourceInvalid("Clip range could not be decoded")

    def stream(self, episode_id: int, start: float, end: float) -> Generator[bytes, None, None]:
        with self._source(episode_id) as source:
            process = subprocess.Popen(
                [self.ffmpeg, *_cut_args(source, start, end),
                 "-c:a", "aac", "-b:a", "128k", "-f", "adts", "pipe:1"],
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=_media_env(),
            )  # fmt: skip
            assert process.stdout is not None
            try:
                while chunk := process.stdout.read1(CHUNK_BYTES):
                    yield chunk
                if process.wait(timeout=5) != 0:
                    raise ClipSourceInvalid("Clip range could not be decoded")
            finally:
                process.stdout.close()
                if process.poll() is None:
                    process.kill()
                    process.wait()
