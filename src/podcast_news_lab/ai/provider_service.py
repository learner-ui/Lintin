"""Application service for LLM provider profiles and credentials."""

from __future__ import annotations

import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass
from threading import RLock
from typing import Any

import httpx

from podcast_news_lab.ai.contracts import AIProviderCreateInput, AISettingsInput
from podcast_news_lab.ai.errors import (
    AIProviderConflict,
    AIProviderNotFound,
    AIProviderSecretError,
    AIProviderValidationError,
)
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai_provider import (
    OpenAICompatibleClient,
    ProviderSettings,
    SecretStore,
    normalize_base_url,
)

# A key that answered "rate limited" sits out this long before rotation picks it again.
KEY_COOLDOWN_SECONDS = 60.0


@dataclass(frozen=True)
class ConfiguredAIProvider:
    settings: ProviderSettings
    profile: dict[str, Any]
    api_key: str
    # Secret-store account of the key in use, so a rate-limited key can sit out.
    key_account: str = ""


class AIProviderService:
    def __init__(
        self,
        store: AIProviderStore,
        secret_store: SecretStore,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.store = store
        self.secret_store = secret_store
        self.transport = transport
        # Display metadata only: never retain credentials or use this for submission.
        self._presence: OrderedDict[str, tuple[float, bool]] = OrderedDict()
        self._presence_lock = RLock()
        # Key rotation is per process (the API runs one worker): next index per provider and
        # monotonic cooldown deadlines per key account.
        self._rotation: dict[int, int] = {}
        self._cooldowns: dict[str, float] = {}
        self._rotation_lock = RLock()

    def _key_present(self, account: str, *, cached: bool) -> bool:
        with self._presence_lock:
            entry = self._presence.get(account)
            if cached and entry is not None and time.monotonic() < entry[0]:
                self._presence.move_to_end(account)
                return entry[1]
            present = bool(self.secret_store.get(account))
            self._presence[account] = (time.monotonic() + 30, present)
            self._presence.move_to_end(account)
            while len(self._presence) > 128:
                self._presence.popitem(last=False)
            return present

    def _invalidate_presence(self, account: str) -> None:
        with self._presence_lock:
            self._presence.pop(account, None)

    def _profile(self, provider_id: int | None = None) -> dict[str, Any]:
        profile = self.store.get(provider_id)
        if profile is None:
            raise AIProviderNotFound("AI provider profile not found")
        return profile

    def internal_profile(self, provider_id: int | None = None) -> dict[str, Any]:
        return self._profile(provider_id)

    def public_profile(
        self, provider_id: int | None = None, *, cached_presence: bool = False
    ) -> dict[str, Any]:
        """Return the active or selected profile without exposing its secret account."""

        return self._public(self._profile(provider_id), cached_presence=cached_presence)

    def public_from_profile(self, profile: dict[str, Any]) -> dict[str, Any]:
        """Render a profile already loaded by a compatibility caller."""

        return self._public(profile)

    def _public(self, profile: dict[str, Any], *, cached_presence: bool = False) -> dict[str, Any]:
        public = dict(profile)
        secret_account = str(public.pop("secret_account"))
        has_primary = self._key_present(secret_account, cached=cached_presence)
        return {
            **public,
            "enabled": bool(public["enabled"]),
            "is_active": bool(public["is_active"]),
            "has_api_key": has_primary,
            "key_count": int(has_primary)
            + len(self._key_accounts({**public, "secret_account": secret_account})[1:]),
        }

    def settings(self, *, cached_presence: bool = False) -> dict[str, Any]:
        return self._public(self._profile(), cached_presence=cached_presence)

    def list_profiles(self, *, cached_presence: bool = False) -> list[dict[str, Any]]:
        return [
            self._public(profile, cached_presence=cached_presence)
            for profile in self.store.ensure_defaults()
        ]

    def configured(
        self,
        *,
        require_enabled: bool = True,
        require_model: bool = True,
        provider_id: int | None = None,
    ) -> ConfiguredAIProvider:
        profile = self._profile(provider_id)
        if require_enabled and not profile["enabled"]:
            raise AIProviderConflict("AI provider is disabled")
        picked = self._next_key(profile)
        if picked is None:
            raise AIProviderConflict("AI provider API key is not configured")
        key_account, api_key = picked
        if not profile["base_url"]:
            raise AIProviderConflict("AI provider URL is required")
        if require_model and not str(profile["model"]).strip():
            raise AIProviderConflict("Choose an AI provider model first")
        return ConfiguredAIProvider(
            settings=ProviderSettings(
                provider_name=str(profile["provider_name"]),
                base_url=str(profile["base_url"]),
                api_mode=str(profile["api_mode"]),
                model=str(profile["model"]),
                reasoning_effort=str(profile["reasoning_effort"]),
            ),
            profile=profile,
            api_key=api_key,
            key_account=key_account,
        )

    def _key_accounts(self, profile: dict[str, Any]) -> list[str]:
        """The profile's own key first, then its enabled extra keys."""
        extra = self.store.list_keys(int(profile["id"])) if profile.get("id") is not None else []
        return [str(profile.get("secret_account") or "default")] + [
            str(row["secret_account"]) for row in extra if row["enabled"]
        ]

    def _next_key(
        self, profile: dict[str, Any], *, avoid: str | None = None
    ) -> tuple[str, str] | None:
        """Round-robin over keys that are not cooling down; all cooling still serves."""
        accounts = [account for account in self._key_accounts(profile) if account != avoid]
        now = time.monotonic()
        with self._rotation_lock:
            ready = [a for a in accounts if self._cooldowns.get(a, 0.0) <= now] or accounts
            start = self._rotation.get(profile.get("id"), 0)
            self._rotation[profile.get("id")] = start + 1
        for offset in range(len(ready)):
            account = ready[(start + offset) % len(ready)]
            key = self.secret_store.get(account)
            if key:
                return account, key
        return None

    def after_rate_limit(self, configured: ConfiguredAIProvider) -> ConfiguredAIProvider | None:
        """Rest the rate-limited key and return the provider on another key, if it has one."""
        with self._rotation_lock:
            self._cooldowns[configured.key_account] = time.monotonic() + KEY_COOLDOWN_SECONDS
        picked = self._next_key(configured.profile, avoid=configured.key_account)
        if picked is None:
            return None
        key_account, api_key = picked
        return ConfiguredAIProvider(
            settings=configured.settings,
            profile=configured.profile,
            api_key=api_key,
            key_account=key_account,
        )

    # Extra keys (rotation pool, admin-only over HTTP) -----------------------------------

    def list_keys(self, provider_id: int) -> list[dict[str, Any]]:
        self._profile(provider_id)
        now = time.monotonic()
        with self._rotation_lock:
            cooling = {a for a, until in self._cooldowns.items() if until > now}
        return [
            {
                "id": row["id"],
                "label": row["label"],
                "enabled": bool(row["enabled"]),
                "cooling_down": row["secret_account"] in cooling,
                "has_api_key": self._key_present(str(row["secret_account"]), cached=True),
                "created_at": row["created_at"],
            }
            for row in self.store.list_keys(provider_id)
        ]

    def add_key(self, provider_id: int, *, label: str, api_key: str) -> list[dict[str, Any]]:
        self._profile(provider_id)
        label = " ".join(label.split())
        api_key = api_key.strip()
        if not label or not api_key:
            raise AIProviderValidationError("Give the key a name and a value")
        account = f"provider-key-{uuid.uuid4().hex}"
        try:
            self.secret_store.set(api_key, account)
        except (ValueError, RuntimeError, OSError) as exc:
            raise AIProviderSecretError(str(exc)) from exc
        try:
            self.store.create_key(provider_id, label=label, secret_account=account)
        except Exception:
            self.secret_store.delete(account)
            raise
        self._invalidate_presence(account)
        return self.list_keys(provider_id)

    def set_key_enabled(self, provider_id: int, key_id: int, enabled: bool) -> list[dict[str, Any]]:
        if self.store.get_key(provider_id, key_id) is None:
            raise AIProviderNotFound("API key not found")
        self.store.set_key_enabled(provider_id, key_id, enabled)
        return self.list_keys(provider_id)

    def delete_key(self, provider_id: int, key_id: int) -> list[dict[str, Any]]:
        row = self.store.get_key(provider_id, key_id)
        if row is None:
            raise AIProviderNotFound("API key not found")
        self.store.delete_key(provider_id, key_id)
        self.secret_store.delete(str(row["secret_account"]))
        self._invalidate_presence(str(row["secret_account"]))
        return self.list_keys(provider_id)

    @staticmethod
    def _normalized_base_url(value: str) -> str:
        try:
            return normalize_base_url(value)
        except ValueError as exc:
            raise AIProviderValidationError(str(exc)) from exc

    def update(self, provider_id: int, request: AISettingsInput) -> dict[str, Any]:
        profile = self._profile(provider_id)
        base_url = self._normalized_base_url(request.base_url)
        secret_account = str(profile["secret_account"])
        model = request.model.strip()
        api_key = (request.api_key or "").strip()
        will_have_api_key = not request.clear_api_key and bool(
            api_key or self.secret_store.get(secret_account)
        )
        if request.enabled and not model:
            raise AIProviderConflict("Choose a model before enabling the provider")
        if request.enabled and not will_have_api_key:
            raise AIProviderConflict("Save an API key before enabling the provider")
        if request.clear_api_key:
            try:
                self.secret_store.delete(secret_account)
            finally:
                self._invalidate_presence(secret_account)
        elif api_key:
            try:
                self.secret_store.set(api_key, secret_account)
            except (ValueError, RuntimeError, OSError) as exc:
                raise AIProviderSecretError(str(exc)) from exc
            finally:
                self._invalidate_presence(secret_account)
        self.store.update(
            provider_id,
            provider_name=" ".join(request.provider_name.split()),
            base_url=base_url,
            api_mode=request.api_mode,
            model=model,
            reasoning_effort=request.reasoning_effort,
            enabled=request.enabled,
        )
        return self._public(self._profile(provider_id))

    def update_active(self, request: AISettingsInput) -> dict[str, Any]:
        return self.update(int(self._profile()["id"]), request)

    def create(self, request: AIProviderCreateInput) -> dict[str, Any]:
        self.store.ensure_defaults()
        base_url = self._normalized_base_url(request.base_url)
        secret_account = f"provider-{uuid.uuid4().hex}"
        api_key = (request.api_key or "").strip()
        model = request.model.strip()
        if request.enabled and not model:
            raise AIProviderConflict("Choose a model before enabling the provider")
        if request.enabled and not api_key:
            raise AIProviderConflict("Save an API key before enabling the provider")
        if request.is_active and not request.enabled:
            raise AIProviderConflict("Enable the provider before setting it as current")
        if api_key:
            try:
                self.secret_store.set(api_key, secret_account)
            except (ValueError, RuntimeError, OSError) as exc:
                raise AIProviderSecretError(str(exc)) from exc
        try:
            provider_id = self.store.create(
                secret_account=secret_account,
                provider_name=" ".join(request.provider_name.split()),
                base_url=base_url,
                api_mode=request.api_mode,
                model=model,
                reasoning_effort=request.reasoning_effort,
                enabled=request.enabled,
                is_active=request.is_active,
            )
        except Exception:
            if api_key:
                self.secret_store.delete(secret_account)
            raise
        return self._public(self._profile(provider_id))

    def activate(self, provider_id: int) -> dict[str, Any]:
        profile = self._profile(provider_id)
        if not profile["enabled"]:
            raise AIProviderConflict("Enable the provider before setting it as current")
        if not str(profile["base_url"]).strip():
            raise AIProviderConflict("Save the provider URL before setting it as current")
        if not str(profile["model"]).strip():
            raise AIProviderConflict("Choose a model before setting this provider as current")
        if not self.secret_store.get(str(profile["secret_account"])):
            raise AIProviderConflict("Save an API key before setting this provider as current")
        self.store.activate(provider_id)
        return self._public(self._profile(provider_id))

    def list_models(self, provider_id: int | None = None) -> dict[str, Any]:
        configured = self.configured(
            require_enabled=False,
            require_model=False,
            provider_id=provider_id,
        )
        with OpenAICompatibleClient(
            configured.settings,
            configured.api_key,
            transport=self.transport,
        ) as client:
            models = client.list_models()
        return {
            "models": models,
            "provider": configured.profile["provider_name"],
            "base_url": configured.profile["base_url"],
        }

    def record_test(self, provider_id: int, *, status: str, message: str) -> None:
        self.store.record_test(provider_id, status=status, message=message)

    def preview_models(self, *, base_url: str, api_key: str | None, provider_id: int | None):
        url = self._normalized_base_url(base_url)
        key = (api_key or "").strip()
        if not key and provider_id is not None:
            profile = self._profile(provider_id)
            # A stored secret must not silently travel to a newly entered host.
            if url != self._normalized_base_url(str(profile["base_url"])):
                raise AIProviderValidationError("地址已变更，请重新填写 API Key 后拉取模型")
            key = self.secret_store.get(str(profile["secret_account"])) or ""
        if not key:
            raise AIProviderValidationError("请填写 API Key 后拉取模型")
        settings = ProviderSettings("Draft", url, "auto", "", "default")
        with OpenAICompatibleClient(settings, key, transport=self.transport) as client:
            return {"models": client.list_models()}

    def delete(self, provider_id: int) -> None:
        profile = self._profile(provider_id)
        if profile["is_active"]:
            raise AIProviderConflict("请先启用另一个服务，再删除当前服务")
        account = str(profile["secret_account"])
        extra_accounts = [str(row["secret_account"]) for row in self.store.list_keys(provider_id)]
        key = self.secret_store.get(account)
        self.secret_store.delete(account)
        try:
            self.store.delete(provider_id)
        except Exception:
            if key:
                self.secret_store.set(key, account)
            raise
        self._invalidate_presence(account)
        for extra in extra_accounts:
            self.secret_store.delete(extra)
            self._invalidate_presence(extra)
