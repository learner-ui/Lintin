from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderKind,
    ASRRequestOutcome,
)
from podcast_news_lab.asr.provider_store import (
    ASRCredentialUnavailable,
    ASRProviderStore,
    ASRProviderStoreError,
)
from podcast_news_lab.db import Database


def provider_store(tmp_path) -> tuple[ASRProviderStore, MemorySecretStore, Database]:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    secrets = MemorySecretStore()
    return ASRProviderStore(database, secrets), secrets, database


def elevenlabs_profile(store: ASRProviderStore) -> dict:
    return next(item for item in store.list_profiles() if item["provider_type"] == "elevenlabs")


def test_migration_seeds_disabled_builtin_profiles_without_credentials(tmp_path) -> None:
    store, _, database = provider_store(tmp_path)

    profiles = store.list_profiles()

    assert [item["provider_type"] for item in profiles] == [
        "elevenlabs",
        "deepinfra",
        "assemblyai",
        "tingwu",
        "local",
    ]
    assert all(item["builtin"] and not item["enabled"] for item in profiles)
    assert profiles[0]["selected_model"] == "scribe_v2"
    assert profiles[0]["credentials"] == []
    with database.connect() as connection:
        assert (
            connection.execute("SELECT COUNT(*) FROM asr_provider_credentials").fetchone()[0] == 0
        )


def test_tingwu_credential_bundle_stays_in_secret_store_and_is_selected_atomically(
    tmp_path,
) -> None:
    store, secrets, database = provider_store(tmp_path)
    profile = next(item for item in store.list_profiles() if item["provider_type"] == "tingwu")
    credential = store.create_credential(
        profile["id"],
        label="北京主凭据",
        access_key_id="fixture-access-id",
        access_key_secret="fixture-access-secret",
        app_key="fixture-app-key",
        oss_bucket="fixture-private-bucket",
    )
    enabled = store.update_profile(
        profile["id"],
        display_name=profile["display_name"],
        base_url=profile["base_url"],
        selected_model=profile["selected_model"],
        enabled=True,
    )
    selected = store.select_credential(profile["id"])

    assert credential["has_api_key"] is True
    assert enabled["ready_credential_count"] == 1
    assert selected.access_key_id == "fixture-access-id"
    assert selected.access_key_secret == "fixture-access-secret"
    assert selected.app_key == "fixture-app-key"
    assert selected.oss_bucket == "fixture-private-bucket"
    assert selected.api_key == ""
    serialized = repr(selected) + repr(enabled)
    for forbidden in (
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        "secret_account",
    ):
        assert forbidden not in serialized

    with database.connect() as connection:
        account = connection.execute(
            "SELECT secret_account FROM asr_provider_credentials WHERE id=?",
            (credential["id"],),
        ).fetchone()[0]
        dump = " ".join(connection.iterdump())
    secret_value = secrets.get(str(account))
    assert secret_value is not None
    assert "fixture-access-secret" in secret_value
    assert "fixture-access-secret" not in dump


def test_tingwu_credential_bundle_requires_every_field(tmp_path) -> None:
    store, _, _ = provider_store(tmp_path)
    profile = next(item for item in store.list_profiles() if item["provider_type"] == "tingwu")

    with pytest.raises(ASRProviderStoreError, match="AccessKey ID"):
        store.create_credential(
            profile["id"],
            label="Incomplete",
            access_key_id="fixture-access-id",
            access_key_secret="fixture-access-secret",
            app_key="fixture-app-key",
        )

    with pytest.raises(ValueError, match="fixed official cn-beijing"):
        store.update_profile(
            profile["id"],
            display_name=profile["display_name"],
            base_url="https://tingwu.example.test",
            selected_model=profile["selected_model"],
            enabled=False,
        )

    with pytest.raises(ASRProviderStoreError, match="fixed offline"):
        store.update_profile(
            profile["id"],
            display_name=profile["display_name"],
            base_url=profile["base_url"],
            selected_model="invented-model",
            enabled=False,
        )


def test_credentials_stay_in_secret_store_and_rotate_only_when_ready(tmp_path) -> None:
    store, secrets, database = provider_store(tmp_path)
    profile = elevenlabs_profile(store)
    profile_id = int(profile["id"])
    first = store.create_credential(profile_id, label="主 Key", api_key="secret-one", enabled=True)
    second = store.create_credential(
        profile_id, label="备用 Key", api_key="secret-two", enabled=True
    )
    profile = store.update_profile(
        profile_id,
        display_name="ElevenLabs",
        base_url=profile["base_url"],
        selected_model="scribe_v2",
        enabled=True,
    )

    serialized = repr(profile)
    assert "secret-one" not in serialized
    assert "secret-two" not in serialized
    assert "secret_account" not in serialized
    assert profile["ready_credential_count"] == 2
    with database.connect() as connection:
        rows = connection.execute(
            "SELECT secret_account FROM asr_provider_credentials ORDER BY id"
        ).fetchall()
    assert [secrets.get(str(row[0])) for row in rows] == ["secret-one", "secret-two"]

    now = datetime(2026, 8, 19, 8, 0, tzinfo=UTC)
    selected_first = store.select_credential(
        profile_id,
        required_capabilities=frozenset({"speaker_diarization", "word_timestamps"}),
        now=now,
    )
    selected_second = store.select_credential(
        profile_id,
        required_capabilities=frozenset({"speaker_diarization"}),
        now=now + timedelta(seconds=1),
    )

    assert selected_first.credential_id == first["id"]
    assert selected_first.api_key == "secret-one"
    assert "secret-one" not in repr(selected_first)
    assert selected_second.credential_id == second["id"]
    assert selected_second.api_key == "secret-two"


def test_failure_policy_never_rotates_unknown_or_accepted_requests(tmp_path) -> None:
    store, _, _ = provider_store(tmp_path)
    profile = elevenlabs_profile(store)
    profile_id = int(profile["id"])
    first = store.create_credential(profile_id, label="A", api_key="key-a")
    second = store.create_credential(profile_id, label="B", api_key="key-b")
    store.update_profile(
        profile_id,
        display_name="ElevenLabs",
        base_url=profile["base_url"],
        selected_model="scribe_v2",
        enabled=True,
    )
    now = datetime(2026, 8, 19, 9, 0, tzinfo=UTC)

    unknown = ASRProviderError(
        "truncated response",
        category=ASRErrorCategory.TRANSIENT,
        request_outcome=ASRRequestOutcome.UNKNOWN,
    )
    assert store.record_failure(first["id"], unknown, now=now) is False
    state = store.get_profile(profile_id, now=now)["credentials"][0]
    assert state["enabled"] is True
    assert state["cooldown_until"] is None
    assert state["last_request_outcome"] == "unknown"

    accepted = ASRProviderError(
        "invalid provider body",
        category=ASRErrorCategory.PROVIDER_FAILURE,
        request_outcome=ASRRequestOutcome.ACCEPTED,
    )
    assert store.record_failure(second["id"], accepted, now=now) is False
    state = store.get_profile(profile_id, now=now)["credentials"][1]
    assert state["enabled"] is True
    assert state["cooldown_until"] is None
    assert state["last_request_outcome"] == "accepted"


def test_rejected_auth_disables_and_rejected_rate_limit_cools_down(tmp_path) -> None:
    store, _, _ = provider_store(tmp_path)
    profile = elevenlabs_profile(store)
    profile_id = int(profile["id"])
    first = store.create_credential(profile_id, label="A", api_key="key-a")
    second = store.create_credential(profile_id, label="B", api_key="key-b")
    store.update_profile(
        profile_id,
        display_name="ElevenLabs",
        base_url=profile["base_url"],
        selected_model="scribe_v2",
        enabled=True,
    )
    now = datetime(2026, 8, 19, 10, 0, tzinfo=UTC)

    authentication = ASRProviderError(
        "HTTP 401",
        category=ASRErrorCategory.AUTHENTICATION,
        request_outcome=ASRRequestOutcome.REJECTED,
    )
    rate_limited = ASRProviderError(
        "HTTP 429",
        category=ASRErrorCategory.RATE_LIMITED,
        request_outcome=ASRRequestOutcome.REJECTED,
        retry_after_seconds=120,
    )

    assert store.record_failure(first["id"], authentication, now=now) is True
    assert store.record_failure(second["id"], rate_limited, now=now) is True
    credentials = store.get_profile(profile_id, now=now)["credentials"]
    assert credentials[0]["enabled"] is False
    assert credentials[1]["ready"] is False
    assert credentials[1]["cooldown_until"] == (now + timedelta(seconds=120)).isoformat()
    with pytest.raises(ASRCredentialUnavailable, match="No enabled"):
        store.select_credential(profile_id, now=now)

    selected = store.select_credential(profile_id, now=now + timedelta(seconds=121))
    assert selected.credential_id == second["id"]


def test_assemblyai_provider_can_be_enabled_and_probe_never_uploads(tmp_path) -> None:
    store, _, _ = provider_store(tmp_path)
    assemblyai = next(
        item for item in store.list_profiles() if item["provider_type"] == "assemblyai"
    )
    store.create_credential(assemblyai["id"], label="Key", api_key="fixture-key")

    enabled = store.update_profile(
        assemblyai["id"],
        display_name="AssemblyAI",
        base_url=assemblyai["base_url"],
        selected_model=assemblyai["selected_model"],
        enabled=True,
    )

    probe = store.probe_profile(assemblyai["id"])
    assert enabled["adapter_status"] == "available"
    assert probe == {
        "status": "CONFIGURED_UNVERIFIED",
        "message": "Configuration is saved. No network request or audio upload was performed.",
        "network_request_performed": False,
        "audio_uploaded": False,
        "paid_verification_required": True,
    }


def test_deepinfra_profile_can_be_enabled_without_probe_uploading_audio(tmp_path) -> None:
    store, _, _ = provider_store(tmp_path)
    profile = next(item for item in store.list_profiles() if item["provider_type"] == "deepinfra")
    store.create_credential(profile["id"], label="Key", api_key="fixture-key")

    enabled = store.update_profile(
        profile["id"],
        display_name=profile["display_name"],
        base_url=profile["base_url"],
        selected_model=profile["selected_model"],
        enabled=True,
    )
    probe = store.probe_profile(profile["id"])

    assert enabled["adapter_status"] == "available"
    assert enabled["enabled"] is True
    assert probe["status"] == "CONFIGURED_UNVERIFIED"
    assert probe["network_request_performed"] is False
    assert probe["audio_uploaded"] is False


def test_episode_processing_assignment_is_ready_explicit_and_unique(tmp_path) -> None:
    store, _, database = provider_store(tmp_path)
    builtin = elevenlabs_profile(store)
    backup = store.create_profile(
        provider_type=ASRProviderKind.ELEVENLABS,
        display_name="Backup ElevenLabs",
    )

    with pytest.raises(ASRProviderStoreError, match="enabled ASR credential"):
        store.update_profile(
            builtin["id"],
            display_name=builtin["display_name"],
            base_url=builtin["base_url"],
            selected_model=builtin["selected_model"],
            enabled=True,
            active_for_tasks=["episode_processing"],
        )

    for profile in (builtin, backup):
        store.create_credential(profile["id"], label="Fixture", api_key=f"key-{profile['id']}")
        store.update_profile(
            profile["id"],
            display_name=profile["display_name"],
            base_url=profile["base_url"],
            selected_model=profile["selected_model"],
            enabled=True,
            active_for_tasks=["episode_processing"],
        )

    profiles = store.list_profiles()
    assert next(item for item in profiles if item["id"] == builtin["id"])["active_for_tasks"] == []
    assert next(item for item in profiles if item["id"] == backup["id"])["active_for_tasks"] == [
        "episode_processing"
    ]
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0


def test_custom_profile_delete_cleans_each_secret_account(tmp_path) -> None:
    store, secrets, _ = provider_store(tmp_path)
    profile = store.create_profile(
        provider_type=ASRProviderKind.ELEVENLABS,
        display_name="备用 ElevenLabs",
    )
    store.create_credential(profile["id"], label="A", api_key="key-a")
    store.create_credential(profile["id"], label="B", api_key="key-b")
    assert len(secrets.values) == 2

    store.delete_profile(profile["id"])

    assert secrets.values == {}
    with pytest.raises(ASRProviderStoreError, match="not found"):
        store.get_profile(profile["id"])
