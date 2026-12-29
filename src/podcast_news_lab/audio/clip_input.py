"""Seekable, single-source input for the hosted FFmpeg subprocess.

FFmpeg needs byte seeks (e.g. the index at the end of an M4A). A pipe loses
those seeks and a file would retain hosted audio. Keep the publisher URL and
all outbound connections in the validated Python client instead.
"""

from __future__ import annotations

import secrets
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import httpx

from podcast_news_lab.audio.publisher import (
    MAX_RELAY_BYTES,
    AudioRelayError,
    audio_chunks,
    open_publisher_audio,
)
from podcast_news_lab.network import OutboundURLRejected

_INITIAL_RANGE = "bytes=0-"
_TIMEOUT = 15


def _check_input(response: httpx.Response, byte_range: str | None) -> None:
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise AudioRelayError("音频来源未返回原始音频字节")
    if response.status_code == 200 and byte_range not in (None, _INITIAL_RANGE):
        raise AudioRelayError("音频来源不支持指定的字节范围")


@contextmanager
def clip_input(url: str) -> Iterator[str]:
    """Expose only this source on a temporary loopback port while FFmpeg runs."""
    path = "/" + secrets.token_urlsafe(32)
    failure: Exception | None = None
    remaining = MAX_RELAY_BYTES
    first = True

    class Handler(BaseHTTPRequestHandler):
        timeout = _TIMEOUT

        def log_message(self, format: str, *args: object) -> None:
            # Neither the capability path nor the source URL belongs in logs.
            pass

        def do_GET(self) -> None:  # noqa: N802
            nonlocal failure, first
            if self.path != path or self.headers.get("Host") != authority:
                self.send_error(404)
                return
            if failure is not None:
                self.send_error(502)
                return
            byte_range = self.headers.get("Range")
            use_initial = first and byte_range in (None, _INITIAL_RANGE)
            first = False
            source = (
                nullcontext(initial)
                if use_initial
                else open_publisher_audio(str(initial.url), byte_range=byte_range, timeout=_TIMEOUT)
            )
            try:
                with source as response:
                    _check_input(response, byte_range)
                    self._copy(response)
            except (BrokenPipeError, ConnectionResetError):
                # FFmpeg closes its previous read when it seeks.
                return
            except (AudioRelayError, OutboundURLRejected, httpx.HTTPError, OSError) as exc:
                failure = exc
                self.close_connection = True
            finally:
                if use_initial:
                    initial.close()

        def _copy(self, response: httpx.Response) -> None:
            nonlocal remaining
            self.send_response_only(response.status_code)
            self.send_header("Connection", "close")
            self.send_header("Content-Type", "application/octet-stream")
            if response.status_code == 206 or response.headers.get("accept-ranges") == "bytes":
                self.send_header("Accept-Ranges", "bytes")
            if response.status_code in (206, 416) and "content-range" in response.headers:
                self.send_header("Content-Range", response.headers["content-range"])
            if response.status_code == 416:
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if "content-length" in response.headers:
                self.send_header("Content-Length", response.headers["content-length"])
            self.end_headers()
            for chunk in audio_chunks(response):
                remaining -= len(chunk)
                if remaining < 0:
                    raise AudioRelayError("片段音频读取超过 1 GB 上限")
                self.wfile.write(chunk)

    # Open the real first read before spawning a subprocess. Do not run a
    # separate one-byte check that could succeed while actual playback fails.
    with open_publisher_audio(url, byte_range=_INITIAL_RANGE, timeout=_TIMEOUT) as initial:
        _check_input(initial, _INITIAL_RANGE)
        if initial.status_code == 416:
            raise AudioRelayError("无法读取音频起始位置")
        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            authority = f"127.0.0.1:{server.server_port}"
            worker = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
            worker.start()
            try:
                yield f"http://{authority}{path}"
            finally:
                server.shutdown()
                worker.join()
                if failure is not None:
                    raise failure
