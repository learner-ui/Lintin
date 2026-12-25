"""Safe HTTP gzip compression for single-body JSON/text responses, skipping SSE and media."""

from __future__ import annotations

import gzip

from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_COMPRESSIBLE_PREFIXES = (
    "application/json",
    "text/plain",
    "text/markdown",
    "text/vtt",
    "application/x-subrip",
)


def _should_skip_path(path: str) -> bool:
    return (
        path == "/api/ask/stream"
        or path.endswith("/audio")
        or path.startswith("/api/uploads")
    )


class SafeAPIGZipMiddleware:
    """Compress complete JSON/text responses while leaving streams and byte-ranges untouched."""

    def __init__(
        self,
        app: ASGIApp,
        *,
        minimum_size: int = 1024,
        compresslevel: int = 5,
    ) -> None:
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or _should_skip_path(scope.get("path", "")):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        if "range" in headers or "gzip" not in headers.get("accept-encoding", "").lower():
            await self.app(scope, receive, send)
            return

        start_message: Message | None = None
        passthrough = False

        async def send_wrapper(message: Message) -> None:
            nonlocal start_message, passthrough
            msg_type = message["type"]
            if msg_type == "http.response.start":
                status = int(message.get("status", 200))
                resp_headers = Headers(raw=message.get("headers", []))
                content_type = resp_headers.get("content-type", "").lower()
                compressible = (
                    status not in {204, 206, 304}
                    and status >= 200
                    and "content-encoding" not in resp_headers
                    and any(content_type.startswith(prefix) for prefix in _COMPRESSIBLE_PREFIXES)
                )
                if not compressible:
                    passthrough = True
                    await send(message)
                    return
                start_message = message
                return

            if msg_type != "http.response.body" or passthrough or start_message is None:
                await send(message)
                return

            body = message.get("body", b"")
            more_body = bool(message.get("more_body", False))
            if more_body:
                # Multi-chunk StreamingResponse / FileResponse: flush immediately unbuffered.
                passthrough = True
                await send(start_message)
                start_message = None
                await send(message)
                return

            mutable = MutableHeaders(raw=list(start_message.get("headers", [])))
            existing_vary = mutable.get("Vary", "")
            if "accept-encoding" not in existing_vary.lower():
                mutable["Vary"] = (
                    f"{existing_vary}, Accept-Encoding" if existing_vary else "Accept-Encoding"
                )
            if len(body) >= self.minimum_size:
                compressed = gzip.compress(body, compresslevel=self.compresslevel)
                if len(compressed) < len(body):
                    body = compressed
                    mutable["Content-Encoding"] = "gzip"
                    mutable["Content-Length"] = str(len(body))
            start_message = {**start_message, "headers": mutable.raw}
            await send(start_message)
            start_message = None
            await send({**message, "body": body})

        await self.app(scope, receive, send_wrapper)
