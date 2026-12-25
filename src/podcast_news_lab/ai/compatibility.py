"""Narrow compatibility ports used while episode and Ask routes migrate.

The application factory used to define these closures inline.  Keeping the
bridge in the AI domain makes the provider and audited-run ownership explicit
without introducing a global service locator or a catch-all ``AppServices``
object.
"""

from __future__ import annotations

from typing import Any

from podcast_news_lab.ai.provider_api import raise_ai_http_error
from podcast_news_lab.ai.provider_service import AIProviderService
from podcast_news_lab.ai.run_service import AIRunService


class AICompatibilityBoundary:
    """Expose only the legacy call signatures still needed by other domains."""

    def __init__(self, providers: AIProviderService, runs: AIRunService) -> None:
        self.providers = providers
        self.runs = runs

    def profile(self, provider_id: int | None = None) -> dict[str, Any]:
        return self.providers.internal_profile(provider_id)

    def public_settings(self) -> dict[str, Any]:
        return self.providers.public_profile()

    def public_providers(self) -> list[dict[str, Any]]:
        return self.providers.list_profiles()

    def configured(
        self,
        require_enabled: bool = True,
        require_model: bool = True,
        provider_id: int | None = None,
    ) -> tuple[Any, dict[str, Any], str]:
        try:
            configured = self.providers.configured(
                require_enabled=require_enabled,
                require_model=require_model,
                provider_id=provider_id,
            )
        except Exception as exc:
            raise_ai_http_error(exc)
            raise AssertionError("AI error mapping must raise") from exc
        return configured.settings, configured.profile, configured.api_key

    def run(self, **kwargs: Any) -> dict[str, Any]:
        """Run one audited request while preserving the old error boundary."""

        try:
            return self.runs.run(**kwargs)
        except Exception as exc:
            raise_ai_http_error(exc)
            raise AssertionError("AI error mapping must raise") from exc
