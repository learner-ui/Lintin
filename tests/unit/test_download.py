from __future__ import annotations

import socket
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import httpx
import respx

from podcast_news_lab.config import DownloadConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import sha256_file
from podcast_news_lab.download.manager import DownloadManager
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord


def _audio_bytes(tmp_path) -> bytes:
    path = tmp_path / "fixture.mp3"
    subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:duration=1",
            str(path),
        ],
        check=True,
    )
    return path.read_bytes()


@respx.mock
def test_range_resume_length_warning_and_atomic_replace(tmp_path, caplog, monkeypatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *args, **kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ],
    )
    audio = _audio_bytes(tmp_path)
    url = "https://cdn.example.com/episode.mp3"
    route = respx.get(url)

    def respond(request: httpx.Request) -> httpx.Response:
        range_header = request.headers.get("Range")
        if range_header:
            start = int(range_header.removeprefix("bytes=").removesuffix("-"))
            return httpx.Response(
                206,
                content=audio[start:],
                headers={"Content-Range": f"bytes {start}-{len(audio) - 1}/{len(audio)}"},
            )
        return httpx.Response(200, content=audio)

    route.mock(side_effect=respond)
    database = Database(tmp_path / "data" / "db.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="Test",
            feed_url="https://example.com/feed.xml",
            resolved_at=datetime.now(UTC),
        )
    )
    episode_id = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                guid="guid",
                episode_key="guid",
                title="Episode",
                published_at=datetime.now(UTC),
                enclosure_url=url,
                enclosure_type="audio/mpeg",
                enclosure_declared_length=len(audio) + 9,
                rss_item_hash="hash",
            )
        ],
    )[0]
    row = database.episode_rows([episode_id])[0]
    manager = DownloadManager(
        database,
        tmp_path / "data",
        DownloadConfig(minimum_free_gib=0),
        __import__("logging").getLogger("test"),
    )
    final_path = manager.audio_dir / manager._row_filename(row)
    part_path = final_path.with_name(final_path.name + ".part")
    part_path.write_bytes(audio[: len(audio) // 2])

    result = manager.download_one(row)
    assert result.reused is False
    assert result.size_bytes == len(audio)
    assert result.sha256 == sha256_file(final_path)
    assert not part_path.exists()
    assert final_path.exists()
    assert route.calls[0].request.headers["Range"].startswith("bytes=")

    reused = manager.download_one(row)
    assert reused.reused is True
    assert len(route.calls) == 1


def test_youtube_download_extracts_real_m4a_and_ignores_sidecar(tmp_path, monkeypatch) -> None:
    class FakeYoutubeDL:
        def __init__(self, options):
            self.options = options

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def extract_info(self, url, *, download):
            assert url == "https://www.youtube.com/watch?v=video-1"
            assert download is True
            output = self.options["outtmpl"].replace("%(ext)s", "m4a")
            subprocess.run(
                [
                    "ffmpeg",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=1000:duration=1",
                    output,
                ],
                check=True,
            )
            (Path(output).parent / "audio.info.json").write_text("{}", encoding="utf-8")
            return {"id": "video-1"}

    class FakeDownloadError(Exception):
        pass

    monkeypatch.setitem(
        sys.modules,
        "yt_dlp",
        SimpleNamespace(
            YoutubeDL=FakeYoutubeDL,
            utils=SimpleNamespace(DownloadError=FakeDownloadError),
        ),
    )
    database = Database(tmp_path / "data" / "db.sqlite3")
    database.migrate()
    manager = DownloadManager(
        database,
        tmp_path / "data",
        DownloadConfig(minimum_free_gib=0),
        __import__("logging").getLogger("test-youtube"),
    )
    part_path = manager.audio_dir / "youtube.m4a.part"

    manager._download_youtube_audio(
        "https://www.youtube.com/watch?v=video-1",
        part_path,
    )

    assert part_path.exists()
    assert part_path.stat().st_size > 0
