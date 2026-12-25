"""Input contracts shared by AI application services and HTTP adapters."""

from __future__ import annotations

from typing import Protocol


class AISettingsInput(Protocol):
    provider_name: str
    base_url: str
    api_mode: str
    model: str
    reasoning_effort: str
    enabled: bool
    api_key: str | None
    clear_api_key: bool


class AIProviderCreateInput(AISettingsInput, Protocol):
    is_active: bool
