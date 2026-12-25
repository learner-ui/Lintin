"""Explicit lifetime helpers for ASR adapters that own network clients.

``ASRProviderPort`` intentionally describes only the transcription capability.
Some adapters additionally own an HTTP connection pool, so their application
service owner must close that optional resource after the request finishes.
Keeping the lifecycle contract separate preserves compatibility with local and
test adapters that do not need a network client.
"""

from __future__ import annotations

from typing import Protocol


class ClosableASRAdapter(Protocol):
    """Optional resource boundary implemented by network-backed adapters."""

    def close(self) -> None:
        """Release provider-owned network resources."""


def close_asr_adapter(adapter: object) -> None:
    """Close an adapter when it exposes the optional lifecycle operation.

    Injected local/fake adapters remain valid without a ``close`` method.  A
    non-callable attribute is treated as a contract error instead of being
    silently ignored, which keeps malformed adapters auditable.
    """

    closer = getattr(adapter, "close", None)
    if closer is None:
        return
    if not callable(closer):
        raise TypeError("ASR adapter close attribute must be callable")
    closer()
