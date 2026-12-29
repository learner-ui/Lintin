"""Pass a publisher's audio through without storing it (hosted offline downloads, ADR 0001).

A browser cannot ``fetch`` a cross-origin enclosure that lacks CORS headers, so saving an
episode for offline listening streams it through the server. Every redirect hop must be a
public address; nothing is written to disk.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import ExitStack

import httpx

from podcast_news_lab.audio.publisher import AudioRelayError, audio_chunks, open_publisher_audio
from podcast_news_lab.network import ValidatedOutboundURL, validate_outbound_url


def open_audio_relay(
    url: str,
    *,
    validate: Callable[[str], ValidatedOutboundURL | None] = validate_outbound_url,
    transport: httpx.BaseTransport | None = None,
    byte_range: str | None = None,
    if_range: str | None = None,
    method: str = "GET",
) -> tuple[Iterator[bytes], dict[str, str], int]:
    with ExitStack() as stack:
        try:
            response = stack.enter_context(
                open_publisher_audio(
                    url, validate=validate, transport=transport, method=method,
                    byte_range=byte_range, if_range=if_range,
                )
            )
        except ValueError as exc:
            raise AudioRelayError("音频地址不是公开网络地址") from exc
        except (OSError, httpx.HTTPError) as exc:
            raise AudioRelayError("音频来源暂时无法连接") from exc

        headers = {"Cache-Control": "no-store", "X-Accel-Buffering": "no"}
        headers["Content-Type"] = response.headers.get("content-type", "application/octet-stream")
        for name in (
            "Content-Range", "Accept-Ranges", "ETag", "Last-Modified",
            "Content-Encoding", "Content-Length",
        ):
            if name in response.headers:
                headers[name] = response.headers[name]
        return _chunks(response, stack.pop_all()), headers, response.status_code


def _chunks(response: httpx.Response, stack: ExitStack) -> Iterator[bytes]:
    with stack:
        yield from audio_chunks(response)
