"""Known error envelopes returned after a gateway already sent HTTP 200."""
from __future__ import annotations

from typing import Any


class ProviderResponseError(RuntimeError):
    """A received rejection, never a provider body or reflected secret."""

    def __init__(self, kind: str) -> None:
        self.kind = kind
        super().__init__(f"Provider returned an error response ({kind})")


def reject_provider_error(data: dict[str, Any]) -> None:
    error = data.get("error")
    if error is None:
        return
    fields = error if isinstance(error, dict) else {}
    values = [fields.get("type"), fields.get("code")]
    categories = (
        ("authentication", {"authentication_error", "invalid_api_key"}),
        ("quota", {"insufficient_quota"}),
        ("rateLimited", {"rate_limit_error", "rate_limit_exceeded"}),
        ("request", {"invalid_request_error"}),
        ("server", {"server_error", "internal_server_error", "internal_error"}),
    )
    for kind, allowed in categories:
        if any(isinstance(value, str) and value in allowed for value in values):
            raise ProviderResponseError(kind)
    raise ProviderResponseError("unknown")
