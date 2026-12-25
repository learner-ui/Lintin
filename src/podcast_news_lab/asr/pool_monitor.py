"""Bounded reads of the existing loopback ASR gateway; no provider calls or writes."""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

import httpx
from pydantic import TypeAdapter, ValidationError

from podcast_news_lab.asr.pool_monitor_models import (
    PoolAccount,
    PoolHealth,
    PoolJob,
    PoolSnapshot,
)

LOGGER = logging.getLogger(__name__)
GATEWAY = "http://127.0.0.1:8319"
MAX_RESPONSE_BYTES = 1_048_576


class PoolMonitorUnavailable(Exception):
    """The gateway cannot currently supply a validated monitoring snapshot."""


def credential_loader(directory: str | None) -> Callable[[], str | None]:
    # systemd provides a read-only per-service copy; never accept a browser path
    # or read the gateway's account secrets/database from the Lintin process.
    path = Path(directory) / "asr-pool-admin" if directory else None

    def load() -> str | None:
        if path is None or not path.is_file():
            return None
        token = path.read_text(encoding="utf-8").strip()
        if not token or len(token) > 512 or "\n" in token or "\r" in token:
            raise ValueError("Invalid monitor credential")
        return token

    return load


class ASRPoolMonitor:
    def __init__(
        self,
        token_loader: Callable[[], str | None] = lambda: None,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.token_loader = token_loader
        self.transport = transport

    @staticmethod
    def _read(client: httpx.Client, path: str) -> object:
        with client.stream("GET", path) as response:
            response.raise_for_status()
            data = bytearray()
            for chunk in response.iter_bytes():
                data.extend(chunk)
                if len(data) > MAX_RESPONSE_BYTES:
                    raise ValueError("Gateway response too large")
            return json.loads(data)

    def snapshot(self) -> PoolSnapshot:
        try:
            token = self.token_loader()
            if not token:
                return PoolSnapshot(configured=False, checked_at=datetime.now(UTC))
            # Fixed loopback origin, no redirects or environment proxies. Only
            # these three GETs exist; the gateway's overview returns a secret and
            # is deliberately not forwarded. Models drop all unlisted fields,
            # including key hints, URLs, notes, error payloads and recent events.
            with httpx.Client(
                base_url=GATEWAY,
                headers={"x-admin-token": token},
                timeout=httpx.Timeout(5, connect=2),
                follow_redirects=False,
                trust_env=False,
                transport=self.transport,
            ) as client:
                health = PoolHealth.model_validate(self._read(client, "/health"))
                accounts = TypeAdapter(list[PoolAccount]).validate_python(
                    self._read(client, "/api/admin/accounts")
                )
                jobs = TypeAdapter(list[PoolJob]).validate_python(
                    self._read(client, "/api/admin/jobs?limit=20")
                )
            if len(accounts) > 500 or len(jobs) > 20:
                raise ValueError("Gateway row limit exceeded")
            return PoolSnapshot(
                configured=True,
                checked_at=datetime.now(UTC),
                health=health,
                accounts=accounts,
                jobs=jobs,
            )
        except (httpx.HTTPError, OSError, ValueError, ValidationError) as exc:
            # Never log gateway response bodies/headers or exception text: those
            # may contain a credential, media URL or supplier error payload.
            LOGGER.warning("ASR pool monitor read failed (%s)", type(exc).__name__)
            raise PoolMonitorUnavailable("ASR 服务暂时不可用，请稍后刷新。") from None
