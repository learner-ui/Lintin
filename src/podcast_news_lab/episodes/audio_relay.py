"""Pass a publisher's audio through without storing it (hosted offline downloads, ADR 0001).

A browser cannot ``fetch`` a cross-origin enclosure that lacks CORS headers, so saving an
episode for offline listening streams it through the server. Every redirect hop must be a
public address; nothing is written to disk.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from contextlib import ExitStack
from urllib.parse import urljoin

import httpx

from podcast_news_lab.library.feed_preview_service import validate_preview_url

MAX_RELAY_BYTES = 1024 * 1024 * 1024
MAX_REDIRECTS = 6


class AudioRelayError(Exception):
    pass


def open_audio_relay(
    url: str,
    *,
    validate: Callable[[str], None] = validate_preview_url,
    transport: httpx.BaseTransport | None = None,
    byte_range: str | None = None,
    if_range: str | None = None,
    method: str = "GET",
) -> tuple[Iterator[bytes], dict[str, str], int]:
    if byte_range and not re.fullmatch(r"bytes=(?:[0-9]+-[0-9]*|-[0-9]+)", byte_range):
        raise AudioRelayError("音频只支持单段字节范围请求")
    stack = ExitStack()
    client = stack.enter_context(
        httpx.Client(
            timeout=httpx.Timeout(15, read=60),
            follow_redirects=False,
            trust_env=False,
            transport=transport,
        )
    )
    try:
        for _ in range(MAX_REDIRECTS):
            try:
                validate(url)
            except (ValueError, OSError) as exc:
                raise AudioRelayError("音频地址不是公开网络地址") from exc
            response = stack.enter_context(
                client.stream(
                    method,
                    url,
                    headers={
                        "User-Agent": "podcast-news-lab/0.1",
                        "Accept-Encoding": "identity",
                        **({"Range": byte_range} if byte_range else {}),
                        **({"If-Range": if_range} if byte_range and if_range else {}),
                    },
                )
            )
            if response.is_redirect:
                url = urljoin(url, response.headers.get("location", ""))
                continue
            if response.status_code not in (200, 206, 416):
                raise AudioRelayError(f"音频来源返回 {response.status_code}")
            # Nginx must forward audio ranges immediately, not accumulate them
            # in its default /api proxy buffers while mobile playback is waiting.
            headers = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
            content_type = response.headers.get("content-type", "application/octet-stream")
            headers["Content-Type"] = content_type
            for name in (
                "Content-Range",
                "Accept-Ranges",
                "ETag",
                "Last-Modified",
                "Content-Encoding",
            ):
                if name in response.headers:
                    headers[name] = response.headers[name]
            if response.status_code == 206:
                match = re.fullmatch(
                    r"bytes ([0-9]+)-([0-9]+)/([0-9]+|\*)", headers.get("Content-Range", "")
                )
                if not match or int(match[1]) > int(match[2]):
                    raise AudioRelayError("音频来源返回无效的字节范围")
                if match[3] != "*" and int(match[3]) > MAX_RELAY_BYTES:
                    raise AudioRelayError("音频超过 1 GB 转发上限")
            if response.headers.get("content-length", "").isdigit():
                if int(response.headers["content-length"]) > MAX_RELAY_BYTES:
                    raise AudioRelayError("音频超过 1 GB 转发上限")
                headers["Content-Length"] = response.headers["content-length"]
            return _chunks(response, stack), headers, response.status_code
        raise AudioRelayError("音频来源重定向次数过多")
    except BaseException:
        stack.close()
        raise


def _chunks(response: httpx.Response, stack: ExitStack) -> Iterator[bytes]:
    sent = 0
    try:
        # MockTransport may supply a pre-read response; real streams retain the
        # publisher's wire bytes and encoding/length for browser Range handling.
        chunks = response.iter_bytes() if response.is_stream_consumed else response.iter_raw()
        for chunk in chunks:
            sent += len(chunk)
            if sent > MAX_RELAY_BYTES:
                return
            yield chunk
    finally:
        stack.close()
