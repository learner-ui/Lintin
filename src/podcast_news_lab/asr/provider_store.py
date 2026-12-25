from __future__ import annotations

import json
import sqlite3
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from threading import RLock
from typing import Any

from podcast_news_lab.ai_provider import SecretStore
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderKind,
    ASRRequestOutcome,
)
from podcast_news_lab.asr.credential_secrets import (
    ASRCredentialSecretError,
    decode_provider_secret,
    encode_provider_secret,
)
from podcast_news_lab.asr.provider_registry import (
    PROVIDER_DEFINITIONS,
    normalize_asr_base_url,
)
from podcast_news_lab.db import Database


class ASRProviderStoreError(ValueError):
    pass


class ASRProfileNotFound(ASRProviderStoreError):
    pass


class ASRCredentialNotFound(ASRProviderStoreError):
    pass


class ASRCredentialUnavailable(ASRProviderStoreError):
    pass


ASR_PROFILE_TASKS = frozenset({"episode_processing"})


@dataclass(frozen=True)
class SelectedASRCredential:
    credential_id: int
    profile_id: int
    provider_type: str
    model: str
    base_url: str
    api_key: str = field(default="", repr=False)
    access_key_id: str = field(default="", repr=False)
    access_key_secret: str = field(default="", repr=False)
    app_key: str = field(default="", repr=False)
    oss_bucket: str = field(default="", repr=False)


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


def _parse_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    parsed = datetime.fromisoformat(value)
    return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)


class ASRProviderStore:
    """SQLite metadata plus SecretStore-backed ASR credentials."""

    def __init__(self, database: Database, secret_store: SecretStore) -> None:
        self.database = database
        self.secret_store = secret_store
        # Display readiness only: never cache secret plaintext in memory.
        self._presence: OrderedDict[tuple[str, str], tuple[float, bool]] = OrderedDict()
        self._presence_lock = RLock()

    def _credential_present(self, provider_type: ASRProviderKind, secret_account: str) -> bool:
        key = (provider_type.value, secret_account)
        now = time.monotonic()
        with self._presence_lock:
            entry = self._presence.get(key)
            if entry is not None and now < entry[0]:
                self._presence.move_to_end(key)
                return entry[1]
            raw_secret = self.secret_store.get(secret_account)
            present = bool(decode_provider_secret(provider_type, raw_secret))
            self._presence[key] = (now + 30.0, present)
            self._presence.move_to_end(key)
            while len(self._presence) > 256:
                self._presence.popitem(last=False)
            return present

    def _invalidate_presence(self, secret_account: str) -> None:
        with self._presence_lock:
            stale = [key for key in self._presence if key[1] == secret_account]
            for key in stale:
                self._presence.pop(key, None)

    def _profile_row(self, profile_id: int) -> sqlite3.Row:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM asr_provider_profiles WHERE id=?", (profile_id,)
            ).fetchone()
        if row is None:
            raise ASRProfileNotFound("ASR provider profile not found")
        return row

    def _credential_row(self, profile_id: int, credential_id: int) -> sqlite3.Row:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT * FROM asr_provider_credentials
                WHERE id=? AND profile_id=?
                """,
                (credential_id, profile_id),
            ).fetchone()
        if row is None:
            raise ASRCredentialNotFound("ASR provider credential not found")
        return row

    def _ensure_label_available(
        self, profile_id: int, label: str, *, exclude_id: int | None = None
    ) -> None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id FROM asr_provider_credentials
                WHERE profile_id=? AND label=? COLLATE NOCASE AND (? IS NULL OR id<>?)
                """,
                (profile_id, label, exclude_id, exclude_id),
            ).fetchone()
        if row is not None:
            raise ASRProviderStoreError("ASR credential labels must be unique within a provider")

    def _public_credential(
        self,
        row: sqlite3.Row | dict[str, Any],
        *,
        provider_type: ASRProviderKind,
        now: datetime,
    ) -> dict[str, Any]:
        credential = dict(row)
        secret_account = str(credential.pop("secret_account"))
        has_api_key = self._credential_present(provider_type, secret_account)
        cooldown_until = _parse_datetime(credential.get("cooldown_until"))
        ready = (
            bool(credential["enabled"])
            and has_api_key
            and (cooldown_until is None or cooldown_until <= now)
        )
        credential["enabled"] = bool(credential["enabled"])
        credential["has_api_key"] = has_api_key
        credential["ready"] = ready
        return credential

    def _public_profile(
        self,
        row: sqlite3.Row,
        *,
        now: datetime,
        credential_rows: list[sqlite3.Row] | None = None,
    ) -> dict[str, Any]:
        profile = dict(row)
        provider_type = ASRProviderKind(str(profile["provider_type"]))
        profile["builtin"] = profile.pop("builtin_key") is not None
        profile["enabled"] = bool(profile["enabled"])
        profile["capabilities"] = json.loads(profile.pop("capabilities_json"))
        profile["active_for_tasks"] = json.loads(profile.pop("active_for_tasks_json"))
        if credential_rows is None:
            with self.database.connect() as connection:
                credential_rows = connection.execute(
                    """
                    SELECT * FROM asr_provider_credentials
                    WHERE profile_id=? ORDER BY id
                    """,
                    (profile["id"],),
                ).fetchall()
        credentials = [
            self._public_credential(credential, provider_type=provider_type, now=now)
            for credential in credential_rows
        ]
        profile["credentials"] = credentials
        profile["ready_credential_count"] = sum(item["ready"] for item in credentials)
        return profile

    def list_profiles(self, *, now: datetime | None = None) -> list[dict[str, Any]]:
        current = now or _utc_now()
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT * FROM asr_provider_profiles
                ORDER BY builtin_key IS NULL,
                    CASE provider_type
                        WHEN 'elevenlabs' THEN 1
                        WHEN 'deepinfra' THEN 2
                        WHEN 'assemblyai' THEN 3
                        WHEN 'tingwu' THEN 4
                        WHEN 'local' THEN 5
                        ELSE 99
                    END,
                    id
                """
            ).fetchall()
            all_credentials = connection.execute(
                "SELECT * FROM asr_provider_credentials ORDER BY profile_id, id"
            ).fetchall()
        by_profile: dict[int, list[sqlite3.Row]] = {}
        for cred in all_credentials:
            by_profile.setdefault(int(cred["profile_id"]), []).append(cred)
        return [
            self._public_profile(
                row,
                now=current,
                credential_rows=by_profile.get(int(row["id"]), []),
            )
            for row in rows
        ]

    def get_profile(self, profile_id: int, *, now: datetime | None = None) -> dict[str, Any]:
        return self._public_profile(self._profile_row(profile_id), now=now or _utc_now())

    def create_profile(
        self,
        *,
        provider_type: ASRProviderKind,
        display_name: str,
        base_url: str | None = None,
        selected_model: str | None = None,
    ) -> dict[str, Any]:
        definition = PROVIDER_DEFINITIONS[provider_type]
        name = " ".join(display_name.split())
        if not name:
            raise ASRProviderStoreError("ASR provider name is required")
        resolved_url = normalize_asr_base_url(
            definition.default_base_url if base_url is None else base_url,
            provider_type,
        )
        model = (definition.default_model if selected_model is None else selected_model).strip()
        timestamp = _iso(_utc_now())
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                INSERT INTO asr_provider_profiles(
                    provider_type, display_name, base_url, selected_model, enabled,
                    adapter_status, capabilities_json, active_for_tasks_json,
                    created_at, updated_at
                ) VALUES (?, ?, ?, ?, 0, ?, ?, '[]', ?, ?)
                """,
                (
                    provider_type.value,
                    name,
                    resolved_url,
                    model,
                    definition.adapter_status,
                    json.dumps(sorted(definition.capabilities), separators=(",", ":")),
                    timestamp,
                    timestamp,
                ),
            )
            profile_id = int(cursor.lastrowid)
        return self.get_profile(profile_id)

    def update_profile(
        self,
        profile_id: int,
        *,
        display_name: str,
        base_url: str,
        selected_model: str,
        enabled: bool,
        active_for_tasks: list[str] | None = None,
    ) -> dict[str, Any]:
        row = self._profile_row(profile_id)
        provider_type = ASRProviderKind(str(row["provider_type"]))
        definition = PROVIDER_DEFINITIONS[provider_type]
        name = " ".join(display_name.split())
        if not name:
            raise ASRProviderStoreError("ASR provider name is required")
        resolved_url = normalize_asr_base_url(base_url, provider_type)
        model = selected_model.strip()
        if provider_type is ASRProviderKind.TINGWU and model != definition.default_model:
            raise ASRProviderStoreError("Tingwu uses the fixed offline 2023-09-30 API model label")
        if enabled and definition.adapter_status != "available":
            raise ASRProviderStoreError("This ASR provider adapter is not implemented yet")
        if enabled and provider_type is not ASRProviderKind.LOCAL:
            public = self.get_profile(profile_id)
            if not public["ready_credential_count"]:
                raise ASRProviderStoreError(
                    "Add an enabled ASR credential before enabling the provider"
                )
        if enabled and provider_type is not ASRProviderKind.LOCAL and not model:
            raise ASRProviderStoreError("ASR provider model is required")
        requested_tasks = (
            json.loads(str(row["active_for_tasks_json"]))
            if active_for_tasks is None
            else active_for_tasks
        )
        unknown_tasks = set(requested_tasks) - ASR_PROFILE_TASKS
        if unknown_tasks:
            raise ASRProviderStoreError("Unknown ASR profile task assignment")
        resolved_tasks = sorted(set(requested_tasks)) if enabled else []
        if resolved_tasks and definition.adapter_status != "available":
            raise ASRProviderStoreError("An unavailable ASR provider cannot own a task")
        if resolved_tasks and provider_type is not ASRProviderKind.LOCAL:
            public = self.get_profile(profile_id)
            if not public["ready_credential_count"]:
                raise ASRProviderStoreError(
                    "A ready ASR credential is required before assigning this task"
                )
        timestamp = _iso(_utc_now())
        with self.database.connect() as connection:
            if resolved_tasks:
                other_rows = connection.execute(
                    "SELECT id, active_for_tasks_json FROM asr_provider_profiles WHERE id<>?",
                    (profile_id,),
                ).fetchall()
                for other in other_rows:
                    other_tasks = json.loads(str(other["active_for_tasks_json"]))
                    remaining = [task for task in other_tasks if task not in resolved_tasks]
                    if remaining != other_tasks:
                        connection.execute(
                            """
                            UPDATE asr_provider_profiles
                            SET active_for_tasks_json=?, updated_at=?
                            WHERE id=?
                            """,
                            (
                                json.dumps(remaining, separators=(",", ":")),
                                timestamp,
                                int(other["id"]),
                            ),
                        )
            connection.execute(
                """
                UPDATE asr_provider_profiles
                SET display_name=?, base_url=?, selected_model=?, enabled=?,
                    active_for_tasks_json=?, updated_at=?
                WHERE id=?
                """,
                (
                    name,
                    resolved_url,
                    model,
                    int(enabled),
                    json.dumps(resolved_tasks, separators=(",", ":")),
                    timestamp,
                    profile_id,
                ),
            )
        return self.get_profile(profile_id)

    def delete_profile(self, profile_id: int) -> None:
        row = self._profile_row(profile_id)
        if row["builtin_key"] is not None:
            raise ASRProviderStoreError("Built-in ASR profiles can be disabled but not deleted")
        with self.database.connect() as connection:
            accounts = [
                str(item[0])
                for item in connection.execute(
                    "SELECT secret_account FROM asr_provider_credentials WHERE profile_id=?",
                    (profile_id,),
                ).fetchall()
            ]
            connection.execute("DELETE FROM asr_provider_profiles WHERE id=?", (profile_id,))
        for account in accounts:
            try:
                self.secret_store.delete(account)
            except (RuntimeError, OSError) as exc:
                raise ASRProviderStoreError("Could not remove ASR credential securely") from exc
            finally:
                self._invalidate_presence(account)

    def create_credential(
        self,
        profile_id: int,
        *,
        label: str,
        api_key: str | None = None,
        access_key_id: str | None = None,
        access_key_secret: str | None = None,
        app_key: str | None = None,
        oss_bucket: str | None = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        profile = self._profile_row(profile_id)
        provider_type = ASRProviderKind(str(profile["provider_type"]))
        if not PROVIDER_DEFINITIONS[provider_type].requires_credentials:
            raise ASRProviderStoreError("Local ASR profiles do not use API credentials")
        normalized_label = " ".join(label.split())
        if not normalized_label:
            raise ASRProviderStoreError("ASR credential label is required")
        try:
            secret = encode_provider_secret(
                provider_type,
                api_key=api_key,
                access_key_id=access_key_id,
                access_key_secret=access_key_secret,
                app_key=app_key,
                oss_bucket=oss_bucket,
            )
        except ASRCredentialSecretError as exc:
            raise ASRProviderStoreError(str(exc)) from exc
        self._ensure_label_available(profile_id, normalized_label)
        account = f"asr-{profile_id}-{uuid.uuid4().hex}"
        try:
            self.secret_store.set(secret, account)
        except (ValueError, RuntimeError, OSError) as exc:
            raise ASRProviderStoreError("Could not save the ASR credential securely") from exc
        timestamp = _iso(_utc_now())
        try:
            with self.database.connect() as connection:
                cursor = connection.execute(
                    """
                    INSERT INTO asr_provider_credentials(
                        profile_id, secret_account, label, enabled, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (profile_id, account, normalized_label, int(enabled), timestamp, timestamp),
                )
                credential_id = int(cursor.lastrowid)
        except sqlite3.IntegrityError as exc:
            try:
                self.secret_store.delete(account)
            except (RuntimeError, OSError) as cleanup_exc:
                raise ASRProviderStoreError("Could not clean up ASR credential") from cleanup_exc
            finally:
                self._invalidate_presence(account)
            raise ASRProviderStoreError(
                "ASR credential labels must be unique within a provider"
            ) from exc
        self._invalidate_presence(account)
        row = self._credential_row(profile_id, credential_id)
        return self._public_credential(row, provider_type=provider_type, now=_utc_now())

    def update_credential(
        self,
        profile_id: int,
        credential_id: int,
        *,
        label: str,
        enabled: bool,
        api_key: str | None = None,
        access_key_id: str | None = None,
        access_key_secret: str | None = None,
        app_key: str | None = None,
        oss_bucket: str | None = None,
    ) -> dict[str, Any]:
        row = self._credential_row(profile_id, credential_id)
        profile = self._profile_row(profile_id)
        provider_type = ASRProviderKind(str(profile["provider_type"]))
        normalized_label = " ".join(label.split())
        if not normalized_label:
            raise ASRProviderStoreError("ASR credential label is required")
        self._ensure_label_available(profile_id, normalized_label, exclude_id=credential_id)
        replacement_requested = any(
            value is not None
            for value in (api_key, access_key_id, access_key_secret, app_key, oss_bucket)
        )
        if replacement_requested:
            try:
                secret = encode_provider_secret(
                    provider_type,
                    api_key=api_key,
                    access_key_id=access_key_id,
                    access_key_secret=access_key_secret,
                    app_key=app_key,
                    oss_bucket=oss_bucket,
                )
            except ASRCredentialSecretError as exc:
                raise ASRProviderStoreError(str(exc)) from exc
            try:
                self.secret_store.set(secret, str(row["secret_account"]))
            except (ValueError, RuntimeError, OSError) as exc:
                raise ASRProviderStoreError(
                    "Could not save the ASR credential in secure storage"
                ) from exc
            finally:
                self._invalidate_presence(str(row["secret_account"]))
        if enabled and not decode_provider_secret(
            provider_type,
            self.secret_store.get(str(row["secret_account"])),
        ):
            raise ASRProviderStoreError("Save an API key before enabling the credential")
        try:
            with self.database.connect() as connection:
                connection.execute(
                    """
                    UPDATE asr_provider_credentials
                    SET label=?, enabled=?, updated_at=?
                    WHERE id=? AND profile_id=?
                    """,
                    (
                        normalized_label,
                        int(enabled),
                        _iso(_utc_now()),
                        credential_id,
                        profile_id,
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise ASRProviderStoreError(
                "ASR credential labels must be unique within a provider"
            ) from exc
        return self._public_credential(
            self._credential_row(profile_id, credential_id),
            provider_type=provider_type,
            now=_utc_now(),
        )

    def delete_credential(self, profile_id: int, credential_id: int) -> None:
        row = self._credential_row(profile_id, credential_id)
        with self.database.connect() as connection:
            connection.execute(
                "DELETE FROM asr_provider_credentials WHERE id=? AND profile_id=?",
                (credential_id, profile_id),
            )
        try:
            self.secret_store.delete(str(row["secret_account"]))
        except (RuntimeError, OSError) as exc:
            raise ASRProviderStoreError(
                "Could not remove the ASR credential from secure storage"
            ) from exc
        finally:
            self._invalidate_presence(str(row["secret_account"]))

    def probe_profile(self, profile_id: int) -> dict[str, Any]:
        profile = self.get_profile(profile_id)
        if profile["adapter_status"] != "available":
            status = "ADAPTER_UNAVAILABLE"
            message = "Provider profile is saved, but its adapter is not implemented yet."
        elif (
            profile["provider_type"] != ASRProviderKind.LOCAL.value
            and not profile["ready_credential_count"]
        ):
            status = "MISSING_CREDENTIAL"
            message = "Add an enabled credential before paid verification."
        else:
            status = "CONFIGURED_UNVERIFIED"
            message = "Configuration is saved. No network request or audio upload was performed."
        timestamp = _iso(_utc_now())
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE asr_provider_profiles
                SET last_probe_at=?, last_probe_status=?, last_probe_message=?, updated_at=?
                WHERE id=?
                """,
                (timestamp, status, message, timestamp, profile_id),
            )
        return {
            "status": status,
            "message": message,
            "network_request_performed": False,
            "audio_uploaded": False,
            "paid_verification_required": profile["provider_type"] != ASRProviderKind.LOCAL.value,
        }

    def select_credential(
        self,
        profile_id: int,
        *,
        required_capabilities: frozenset[str] = frozenset(),
        now: datetime | None = None,
    ) -> SelectedASRCredential:
        return self._select_credential(
            profile_id,
            required_capabilities=required_capabilities,
            require_enabled_profile=True,
            mark_selected=True,
            now=now,
        )

    def select_verification_credential(
        self,
        profile_id: int,
        *,
        required_capabilities: frozenset[str] = frozenset(),
        now: datetime | None = None,
    ) -> SelectedASRCredential:
        """Select one configured key without requiring production activation."""

        return self._select_credential(
            profile_id,
            required_capabilities=required_capabilities,
            require_enabled_profile=False,
            mark_selected=False,
            now=now,
        )

    def _select_credential(
        self,
        profile_id: int,
        *,
        required_capabilities: frozenset[str],
        require_enabled_profile: bool,
        mark_selected: bool,
        now: datetime | None,
    ) -> SelectedASRCredential:
        current = now or _utc_now()
        profile = self._profile_row(profile_id)
        if require_enabled_profile and not bool(profile["enabled"]):
            raise ASRCredentialUnavailable("ASR provider profile is disabled")
        if profile["adapter_status"] != "available":
            raise ASRCredentialUnavailable("ASR provider adapter is unavailable")
        provider_type = ASRProviderKind(str(profile["provider_type"]))
        if not PROVIDER_DEFINITIONS[provider_type].requires_credentials:
            raise ASRCredentialUnavailable("Local ASR does not use credential selection")
        capabilities = frozenset(json.loads(str(profile["capabilities_json"])))
        if not required_capabilities <= capabilities:
            raise ASRCredentialUnavailable("ASR provider lacks required capabilities")
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT * FROM asr_provider_credentials
                WHERE profile_id=? AND enabled=1
                  AND (cooldown_until IS NULL OR cooldown_until<=?)
                ORDER BY last_selected_at IS NOT NULL, last_selected_at, id
                """,
                (profile_id, _iso(current)),
            ).fetchall()
        for row in rows:
            secret = decode_provider_secret(
                provider_type,
                self.secret_store.get(str(row["secret_account"])),
            )
            if not secret:
                continue
            if mark_selected:
                self.mark_credential_selected(int(row["id"]), now=current)
            return SelectedASRCredential(
                credential_id=int(row["id"]),
                profile_id=profile_id,
                provider_type=provider_type.value,
                model=str(profile["selected_model"]),
                base_url=str(profile["base_url"]),
                **secret,
            )
        raise ASRCredentialUnavailable("No enabled ASR credential is ready")

    def mark_credential_selected(self, credential_id: int, *, now: datetime | None = None) -> None:
        timestamp = _iso(now or _utc_now())
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE asr_provider_credentials
                SET last_selected_at=?, updated_at=? WHERE id=?
                """,
                (timestamp, timestamp, credential_id),
            )

    def record_success(self, credential_id: int, *, now: datetime | None = None) -> None:
        timestamp = _iso(now or _utc_now())
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE asr_provider_credentials
                SET cooldown_until=NULL, last_error_category=NULL,
                    last_request_outcome=NULL, last_success_at=?, updated_at=?
                WHERE id=?
                """,
                (timestamp, timestamp, credential_id),
            )

    def record_failure(
        self,
        credential_id: int,
        error: ASRProviderError,
        *,
        now: datetime | None = None,
    ) -> bool:
        current = now or _utc_now()
        enabled_update: int | None = None
        cooldown_until: str | None = None
        safe_outcome = error.request_outcome in (
            ASRRequestOutcome.NOT_SUBMITTED,
            ASRRequestOutcome.REJECTED,
        )
        if safe_outcome and error.category is ASRErrorCategory.AUTHENTICATION:
            enabled_update = 0
        elif safe_outcome and error.category is ASRErrorCategory.RATE_LIMITED:
            delay = error.retry_after_seconds if error.retry_after_seconds is not None else 60.0
            cooldown_until = _iso(current + timedelta(seconds=max(0.0, delay)))
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE asr_provider_credentials
                SET enabled=COALESCE(?, enabled), cooldown_until=COALESCE(?, cooldown_until),
                    last_error_category=?, last_request_outcome=?, updated_at=?
                WHERE id=?
                """,
                (
                    enabled_update,
                    cooldown_until,
                    error.category.value,
                    error.request_outcome.value,
                    _iso(current),
                    credential_id,
                ),
            )
        return error.safe_to_failover
