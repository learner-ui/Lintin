from __future__ import annotations

import logging
import os
import random
import shutil
import tempfile
import time
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from sqlite3 import Row
from typing import Any

import httpx

from podcast_news_lab.config import DownloadConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.filenames import episode_filename
from podcast_news_lab.download.integrity import (
    AudioIntegrityError,
    probe_audio,
    sha256_file,
    validate_existing,
)
from podcast_news_lab.feeds.external import youtube_video_id
from podcast_news_lab.logging import log_event
from podcast_news_lab.network import (
    MAX_OUTBOUND_REDIRECTS,
    OutboundURLRejected,
    open_validated_stream,
    validate_outbound_url_syntax,
)

TRANSIENT_STATUS = {408, 409, 425, 429, 500, 502, 503, 504}


class PermanentDownloadError(RuntimeError):
    """The server rejected a request in a way that should not be retried."""


class InsufficientDiskSpaceError(OSError):
    """Local capacity prevented audio preparation, before provider submission."""


@dataclass(frozen=True)
class DownloadResult:
    episode_id: int
    path: Path
    size_bytes: int
    sha256: str
    duration_seconds: float
    reused: bool


class DownloadManager:
    def __init__(
        self,
        database: Database,
        root: Path,
        config: DownloadConfig,
        logger: logging.Logger,
    ) -> None:
        self.database = database
        self.root = root
        self.config = config
        self.logger = logger
        self.audio_dir = root / "audio"
        self.audio_dir.mkdir(parents=True, exist_ok=True)

    def _check_space(self, expected_bytes: int | None = None) -> None:
        free = shutil.disk_usage(self.root).free
        required = int(self.config.minimum_free_gib * 1024**3)
        if expected_bytes:
            required += expected_bytes
        if free < required:
            raise InsufficientDiskSpaceError(
                f"Insufficient disk: {free / 1024**3:.2f} GiB free, "
                f"{required / 1024**3:.2f} GiB required"
            )

    def estimate(self, episodes: Sequence[Row]) -> dict[str, int | float]:
        declared = [
            int(row["enclosure_declared_length"])
            for row in episodes
            if row["enclosure_declared_length"]
        ]
        known = sum(declared)
        unknown = len(episodes) - len(declared)
        historical: list[int] = []
        with self.database.connect() as connection:
            historical = [
                int(row[0])
                for row in connection.execute(
                    "SELECT size_bytes FROM artifacts "
                    "WHERE kind='audio' AND status='succeeded' AND size_bytes IS NOT NULL"
                )
            ]
        fallback = int(sum(historical) / len(historical)) if historical else 25 * 1024**2
        return {
            "episodes": len(episodes),
            "declared_bytes": known,
            "unknown_count": unknown,
            "estimated_bytes": known + unknown * fallback,
        }

    def download_many(self, episodes: Sequence[Row]) -> tuple[list[DownloadResult], list[str]]:
        estimate = self.estimate(episodes)
        self._check_space(int(estimate["estimated_bytes"]))
        successes: list[DownloadResult] = []
        failures: list[str] = []
        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=self.config.concurrency) as executor:
            futures = {executor.submit(self.download_one, row): row for row in episodes}
            total = len(futures)
            for completed, future in enumerate(as_completed(futures), start=1):
                row = futures[future]
                try:
                    successes.append(future.result())
                except Exception as exc:  # noqa: BLE001 - per-episode isolation
                    failures.append(f"{row['id']} {row['title']}: {exc}")
                    self.logger.error("下载失败 [%s] %s: %s", row["id"], row["title"], exc)
                elapsed = max(time.monotonic() - started, 0.001)
                rate = completed / elapsed
                eta = (total - completed) / rate if rate else 0
                self.logger.info(
                    "下载进度 %d/%d，成功 %d，失败 %d，预计剩余 %.1f 分钟",
                    completed,
                    total,
                    len(successes),
                    len(failures),
                    eta / 60,
                )
        return successes, failures

    def _row_filename(self, row: Row) -> str:
        return episode_filename(
            row["published_at"],
            row["episode_key"],
            row["title"],
            row["enclosure_url"],
            row["enclosure_type"],
        )

    def preflight_episode_space(self, row: Any) -> None:
        episode_id = int(row["id"])
        declared = (
            int(row["enclosure_declared_length"])
            if row["enclosure_declared_length"]
            else None
        )
        try:
            self._check_space(declared)
        except InsufficientDiskSpaceError as exc:
            final_path = self.audio_dir / self._row_filename(row)
            part_path = final_path.with_name(final_path.name + ".part")
            self.database.upsert_artifact(
                episode_id,
                "audio",
                part_path,
                "failed",
                size_bytes=part_path.stat().st_size if part_path.exists() else None,
                error_message=str(exc),
            )
            raise

    def download_one(self, row: Row) -> DownloadResult:
        episode_id = int(row["id"])
        final_path = self.audio_dir / self._row_filename(row)
        part_path = final_path.with_name(final_path.name + ".part")
        artifact = self.database.artifact(episode_id, "audio")
        if artifact and artifact["status"] == "succeeded" and final_path.exists():
            try:
                probe = validate_existing(final_path, artifact["sha256"])
                return DownloadResult(
                    episode_id,
                    final_path,
                    probe.size_bytes,
                    artifact["sha256"],
                    probe.duration_seconds,
                    True,
                )
            except AudioIntegrityError:
                self.logger.warning("已有音频校验失败，将重新下载: %s", final_path.name)

        self.database.upsert_artifact(episode_id, "audio", part_path, "in_progress")
        last_error: Exception | None = None
        for attempt in range(1, self.config.attempts + 1):
            try:
                self._check_space()
                if row["enclosure_type"] == "video/youtube":
                    self._download_youtube_audio(row["enclosure_url"], part_path)
                else:
                    self._stream_download(row["enclosure_url"], part_path)
                probe = probe_audio(part_path)
                digest = sha256_file(part_path)
                declared = row["enclosure_declared_length"]
                if declared and int(declared) != probe.size_bytes:
                    log_event(
                        self.logger,
                        logging.WARNING,
                        f"RSS length 与实际文件不同: {final_path.name}",
                        "rss_length_mismatch",
                        episode_id=episode_id,
                        declared_bytes=int(declared),
                        actual_bytes=probe.size_bytes,
                    )
                os.replace(part_path, final_path)
                self.database.upsert_artifact(
                    episode_id,
                    "audio",
                    final_path,
                    "succeeded",
                    sha256=digest,
                    size_bytes=probe.size_bytes,
                    model_or_tool_version="ffprobe",
                )
                return DownloadResult(
                    episode_id,
                    final_path,
                    probe.size_bytes,
                    digest,
                    probe.duration_seconds,
                    False,
                )
            except (PermanentDownloadError, InsufficientDiskSpaceError) as exc:
                last_error = exc
                break
            except (
                httpx.HTTPStatusError,
                httpx.TransportError,
                httpx.TimeoutException,
                AudioIntegrityError,
                OSError,
            ) as exc:
                last_error = exc
                if attempt >= self.config.attempts:
                    break
                delay = min(2 ** (attempt - 1), 30) + random.random()
                self.logger.warning(
                    "下载重试 %d/%d [%s]，%.1f 秒后继续: %s",
                    attempt,
                    self.config.attempts,
                    row["title"],
                    delay,
                    exc,
                )
                time.sleep(delay)

        message = str(last_error or "unknown download failure")
        self.database.upsert_artifact(
            episode_id,
            "audio",
            part_path,
            "failed",
            size_bytes=part_path.stat().st_size if part_path.exists() else None,
            error_message=message,
        )
        if isinstance(last_error, InsufficientDiskSpaceError):
            raise last_error
        raise RuntimeError(message)

    def _download_youtube_audio(self, url: str, part_path: Path) -> None:
        # RSS also supplies enclosure_type. A video/youtube label alone must
        # never hand an arbitrary publisher URL to yt-dlp's generic extractor.
        try:
            validate_outbound_url_syntax(url)
        except OutboundURLRejected as exc:
            raise PermanentDownloadError("Invalid YouTube video URL") from exc
        video_id = youtube_video_id(url)
        if not video_id:
            raise PermanentDownloadError("Invalid YouTube video URL")
        watch_url = f"https://www.youtube.com/watch?v={video_id}"
        try:
            import yt_dlp
        except ImportError as exc:  # pragma: no cover - dependency guard for partial installs
            raise PermanentDownloadError("YouTube audio download requires yt-dlp") from exc

        with tempfile.TemporaryDirectory(prefix="pnlab-youtube-", dir=part_path.parent) as temp:
            output = str(Path(temp) / "audio.%(ext)s")
            options = {
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "format": "bestaudio[ext=m4a]/bestaudio/best",
                "outtmpl": output,
                "postprocessors": [
                    {
                        "key": "FFmpegExtractAudio",
                        "preferredcodec": "m4a",
                        "preferredquality": "0",
                    }
                ],
            }
            try:
                with yt_dlp.YoutubeDL(options) as client:
                    client.extract_info(watch_url, download=True)
            except yt_dlp.utils.DownloadError as exc:
                raise OSError(f"YouTube audio download failed: {exc}") from exc
            candidates = [
                path
                for path in Path(temp).iterdir()
                if path.is_file() and path.suffix.lower() == ".m4a"
            ]
            if len(candidates) != 1 or candidates[0].stat().st_size == 0:
                raise AudioIntegrityError("YouTube download produced no single audio file")
            os.replace(candidates[0], part_path)

    def _stream_download(self, url: str, part_path: Path) -> None:
        existing = part_path.stat().st_size if self.config.resume and part_path.exists() else 0
        headers = {"User-Agent": "podcast-news-lab/0.1 (+personal research)"}
        if existing:
            headers["Range"] = f"bytes={existing}-"
        timeout = httpx.Timeout(self.config.timeout_seconds, connect=30)
        max_redirects = MAX_OUTBOUND_REDIRECTS if self.config.follow_redirects else 0
        try:
            with open_validated_stream(
                url,
                headers=headers,
                timeout=timeout,
                max_redirects=max_redirects,
            ) as (response, _final_url):
                status = response.status_code
                if status in TRANSIENT_STATUS:
                    raise httpx.HTTPStatusError(
                        f"transient HTTP {status}",
                        request=response.request,
                        response=response,
                    )
                if 400 <= status < 500:
                    raise PermanentDownloadError(f"permanent HTTP {status}")
                if not response.is_success:
                    raise httpx.HTTPStatusError(
                        f"unexpected HTTP {status}", request=response.request, response=response
                    )
                append = existing > 0 and status == 206
                mode = "ab" if append else "wb"
                if existing and not append:
                    self.logger.info("服务器未接受 Range，从头重下: %s", part_path.name)
                with part_path.open(mode) as handle:
                    for chunk in response.iter_bytes(chunk_size=1024 * 1024):
                        if chunk:
                            handle.write(chunk)
                    handle.flush()
                    os.fsync(handle.fileno())
        except OutboundURLRejected as exc:
            raise PermanentDownloadError("Audio URL requires a public network address") from exc
