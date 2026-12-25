from __future__ import annotations

import re
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO

import httpx

from podcast_news_lab.audio.ffmpeg import FFmpegError, run_ffmpeg
from podcast_news_lab.download.integrity import AudioIntegrityError, probe_audio

FULL_AUDIO_UPLOAD_PROFILE = "full-audio-opus-32k-24khz-mono-v2"
FULL_AUDIO_TRANSCODE_THRESHOLD_BYTES = 32 * 1024 * 1024
MAX_DURATION_DRIFT_SECONDS = 1.0
TRANSPORT_ERROR_DETAIL_LIMIT = 320
_URL_PATTERN = re.compile(r"https?://[^\s\"'<>]+", re.IGNORECASE)


class FullAudioUploadPreparationError(RuntimeError):
    """The complete provider upload file could not be prepared safely."""


class UploadProgressReader:
    """Preserve streaming file semantics while auditing provider consumption."""

    def __init__(self, handle: BinaryIO, path: Path) -> None:
        self._handle = handle
        self.bytes_total = path.stat().st_size
        self.bytes_read = 0

    def read(self, size: int = -1) -> bytes:
        chunk = self._handle.read(size)
        self.bytes_read = max(self.bytes_read, self._handle.tell())
        return chunk

    def __iter__(self) -> Iterator[bytes]:
        while chunk := self.read(64 * 1024):
            yield chunk

    def seek(self, offset: int, whence: int = 0) -> int:
        return self._handle.seek(offset, whence)

    def tell(self) -> int:
        return self._handle.tell()

    def fileno(self) -> int:
        return self._handle.fileno()


def safe_transport_error_message(
    prefix: str,
    exc: httpx.RequestError,
    *,
    secrets: tuple[str, ...] = (),
    upload: UploadProgressReader | None = None,
) -> str:
    """Describe a transport failure without leaking secrets or complete URLs."""

    detail = " ".join(str(exc).split())
    detail = _URL_PATTERN.sub("[redacted-url]", detail)
    for secret in secrets:
        if secret:
            detail = detail.replace(secret, "[redacted-secret]")
    suffix = type(exc).__name__
    if detail:
        suffix = f"{suffix}: {detail}"
    if upload is not None:
        suffix = f"{suffix}; upload read {upload.bytes_read}/{upload.bytes_total} bytes"
    return f"{prefix} ({suffix})"[:TRANSPORT_ERROR_DETAIL_LIMIT]


@contextmanager
def prepare_full_audio_upload(source: Path, staging_root: Path) -> Iterator[Path]:
    """Yield one complete audio file suitable for a stable provider upload.

    Small files are uploaded unchanged. Larger files are transcoded as one
    continuous mono Opus stream; the program is never chunked or truncated.
    """

    try:
        source_probe = probe_audio(source)
    except AudioIntegrityError as exc:
        raise FullAudioUploadPreparationError("Source audio is not decodable") from exc
    if source_probe.size_bytes <= FULL_AUDIO_TRANSCODE_THRESHOLD_BYTES:
        yield source
        return

    staging_root.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="full-audio-", dir=staging_root) as temporary:
            target = Path(temporary) / "full-audio.opus"
            run_ffmpeg(
                [
                    "-i",
                    str(source),
                    "-map",
                    "0:a:0",
                    "-map_metadata",
                    "-1",
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "24000",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "32k",
                    "-vbr",
                    "on",
                    "-application",
                    "audio",
                    str(target),
                ]
            )
            target_probe = probe_audio(target)
            if abs(target_probe.duration_seconds - source_probe.duration_seconds) > (
                MAX_DURATION_DRIFT_SECONDS
            ):
                raise FullAudioUploadPreparationError(
                    "Prepared upload does not preserve the complete audio duration"
                )
            if target_probe.size_bytes >= source_probe.size_bytes:
                raise FullAudioUploadPreparationError(
                    "Prepared upload is not smaller than the extracted source audio"
                )
            yield target
    except (AudioIntegrityError, FFmpegError, OSError) as exc:
        raise FullAudioUploadPreparationError(
            "Could not prepare the complete audio upload"
        ) from exc
