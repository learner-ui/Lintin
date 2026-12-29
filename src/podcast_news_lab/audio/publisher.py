"""One validated, bounded HTTP audio request for playback and clip seeking."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager

import httpx

from podcast_news_lab.network import (
    ValidatedOutboundURL,
    open_validated_stream,
    validate_outbound_url,
)

MAX_RELAY_BYTES = 1024**3
DEFAULT_TIMEOUT = httpx.Timeout(15, read=60)


class AudioRelayError(Exception):
    """Safe failure message for the media API."""


class AudioSourceMissing(AudioRelayError):
    """Cannot use this source, even if a network connection is available."""


def _check_range(response: httpx.Response, byte_range: str | None) -> None:
    if response.status_code in (404, 410):
        raise AudioSourceMissing("音频来源已不可用")
    if response.status_code not in (200, 206, 416):
        raise AudioRelayError(f"音频来源返回 {response.status_code}")
    length = response.headers.get("content-length")
    if length is not None:
        if not re.fullmatch(r"[0-9]{1,20}", length):
            raise AudioRelayError("音频来源返回无效的字节长度")
        if int(length) > MAX_RELAY_BYTES:
            raise AudioRelayError("音频超过 1 GB 转发上限")
    if response.status_code == 416:
        value = response.headers.get("content-range")
        if value is not None and not re.fullmatch(r"bytes \*/[0-9]{1,20}", value):
            raise AudioRelayError("音频来源返回无效的字节范围")
    if response.status_code != 206:
        return
    match = re.fullmatch(
        r"bytes ([0-9]{1,20})-([0-9]{1,20})/([0-9]{1,20}|\*)",
        response.headers.get("content-range", ""),
    )
    if not match or not byte_range or int(match[1]) > int(match[2]):
        raise AudioRelayError("音频来源返回无效的字节范围")
    if int(match[2]) >= MAX_RELAY_BYTES or (match[3] != "*" and int(match[3]) > MAX_RELAY_BYTES):
        raise AudioRelayError("音频超过 1 GB 转发上限")
    if (match[3] != "*" and int(match[2]) >= int(match[3])) or (
        length is not None and int(length) != int(match[2]) - int(match[1]) + 1
    ):
        raise AudioRelayError("音频来源返回不一致的字节范围")
    first, last = byte_range.removeprefix("bytes=").split("-")
    if first:
        if int(match[1]) != int(first) or (last and int(match[2]) > int(last)):
            raise AudioRelayError("音频来源未返回请求的字节范围")
    elif match[3] != "*" and (
        int(match[1]) != max(0, int(match[3]) - int(last)) or int(match[2]) != int(match[3]) - 1
    ):
        raise AudioRelayError("音频来源未返回请求的字节范围")


@contextmanager
def open_publisher_audio(
    url: str,
    *,
    validate: Callable[[str], ValidatedOutboundURL | None] = validate_outbound_url,
    transport: httpx.BaseTransport | None = None,
    byte_range: str | None = None,
    if_range: str | None = None,
    method: str = "GET",
    timeout: float | httpx.Timeout = DEFAULT_TIMEOUT,
) -> Iterator[httpx.Response]:
    if byte_range and not re.fullmatch(
        r"bytes=(?:[0-9]{1,20}-[0-9]{0,20}|-[0-9]{1,20})", byte_range
    ):
        raise AudioRelayError("音频只支持单段字节范围请求")
    headers = {"User-Agent": "podcast-news-lab/0.1", "Accept-Encoding": "identity"}
    if byte_range:
        headers["Range"] = byte_range
        if if_range:
            headers["If-Range"] = if_range
    with open_validated_stream(
        url,
        method=method,
        headers=headers,
        timeout=timeout,
        validator=validate,
        transport=transport,
    ) as (response, _):
        _check_range(response, byte_range)
        yield response


def audio_chunks(response: httpx.Response) -> Iterator[bytes]:
    # Mock transports can return pre-read data. Preserve real wire bytes for Range.
    chunks = response.iter_bytes() if response.is_stream_consumed else response.iter_raw()
    sent = 0
    for chunk in chunks:
        sent += len(chunk)
        if sent > MAX_RELAY_BYTES:
            raise AudioRelayError("音频超过 1 GB 转发上限")
        if chunk:
            yield chunk
