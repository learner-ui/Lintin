"""Opt-in, content-only cloud deployment; the local application stays unchanged."""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from pathlib import Path

from fastapi import FastAPI
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from podcast_news_lab.api.app import PROJECT_ROOT, create_app

# An allowlist is intentional: adding a new GET route must not expose management
# state or an expensive operation to visitors automatically.
CONTENT_PATHS = re.compile(
    r"/api/(?:health|stats|episodes|podcasts|lists|clips|highlights|search"
    r"|search/(?:transcripts|corpora)"
    r"|discovery/(?:home|episodes|podcasts|collections)"
    r"|discovery/collections/[A-Za-z0-9_-]+"
    r"|discovery/podcasts/[0-9]+/episodes"
    r"|episodes/[0-9]+(?:/(?:related|speakers|audio|translations))?"
    r"|podcasts/[0-9]+|lists/[0-9]+"
    r"|clips/[A-Za-z0-9_-]+(?:/(?:audio|summary))?)"
)


class BetaReadOnly:
    """Reject outside the content boundary before any router side effects."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] == "http" and (
            scope["method"] not in {"GET", "HEAD"} or CONTENT_PATHS.fullmatch(scope["path"]) is None
        ):
            response = JSONResponse(
                {"detail": "This Beta is read-only; this operation is unavailable."},
                status_code=403,
                headers={"Cache-Control": "no-store"},
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


class DisabledBetaCredentials:
    """Never consult environment keys, Keychain, or fallback credential files."""

    def get(self, account: str = "default") -> None:
        return None

    def set(self, value: str, account: str = "default") -> None:
        raise RuntimeError("Provider credentials are disabled in the read-only Beta")

    def delete(self, account: str = "default") -> None:
        raise RuntimeError("Provider credentials are disabled in the read-only Beta")


def create_beta_app(environ: Mapping[str, str] | None = None) -> FastAPI:
    env = os.environ if environ is None else environ
    if env.get("PNLAB_BETA_READ_ONLY") != "1":
        raise ValueError("The Beta entrypoint requires PNLAB_BETA_READ_ONLY=1")
    value = env.get("PNLAB_BETA_DATA_ROOT", "")
    root = Path(value).expanduser()
    if not value or not root.is_absolute():
        raise ValueError("PNLAB_BETA_DATA_ROOT must be an explicit absolute path")
    root = root.resolve()
    if root == Path(root.anchor) or root == PROJECT_ROOT or root.is_relative_to(PROJECT_ROOT):
        raise ValueError("Beta data must be outside the source checkout and personal data")
    app = create_app(
        database_path=root / "beta.sqlite3",
        data_root=root,
        secret_store=DisabledBetaCredentials(),
        asr_secret_store=DisabledBetaCredentials(),
    )
    app.add_middleware(BetaReadOnly)
    return app
