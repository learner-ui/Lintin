from __future__ import annotations

import json
import math
import sqlite3
import struct
import tempfile
import wave
from contextlib import contextmanager
from pathlib import Path

from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderResponse,
    ASRRequestOutcome,
    CanonicalSegment,
    CanonicalTranscript,
    CanonicalWord,
)
from podcast_news_lab.web_api import create_app


def asr_client(tmp_path: Path) -> tuple[TestClient, MemorySecretStore, Path]:
    database_path = tmp_path / "library.sqlite3"
    secrets = MemorySecretStore()
    app = create_app(
        database_path=database_path,
        data_root=tmp_path / "data",
        secret_store=MemorySecretStore(),
        asr_secret_store=secrets,
    )
    return TestClient(app), secrets, database_path


def profile_by_type(client: TestClient, provider_type: str) -> dict:
    response = client.get("/api/asr/providers")
    assert response.status_code == 200
    return next(profile for profile in response.json() if profile["provider_type"] == provider_type)


class FakeVerificationAdapter:
    provider = "elevenlabs"
    model = "scribe_v2"
    identity_options = {
        "diarize": True,
        "tag_audio_events": False,
        "timestamps_granularity": "word",
        "use_multi_channel": False,
    }

    def __init__(self, error: ASRProviderError | None = None) -> None:
        self.error = error
        self.calls = 0
        self.close_calls = 0

    def close(self) -> None:
        self.close_calls += 1

    def transcribe_with_response(self, request):  # noqa: ANN001, ANN201
        self.calls += 1
        if self.error is not None:
            raise self.error
        transcript = CanonicalTranscript(
            provider=self.provider,
            model=self.model,
            request_id="provider-request-abcdef",
            audio_sha256=request.audio_sha256,
            audio_duration_seconds=request.audio_duration_seconds,
            language="zho",
            text="这是虚构的接口测试语音。",
            segments=[
                CanonicalSegment(
                    start_seconds=0,
                    end_seconds=min(0.8, request.audio_duration_seconds),
                    text="这是虚构的接口测试语音。",
                    speaker="speaker_0",
                )
            ],
            words=[
                CanonicalWord(
                    text="这是虚构的接口测试语音。",
                    start_seconds=0,
                    end_seconds=min(0.8, request.audio_duration_seconds),
                    speaker="speaker_0",
                )
            ],
            capabilities=ASRCapabilities(
                speaker_diarization=True,
                word_timestamps=True,
                segment_timestamps=True,
            ),
        )
        return ASRProviderResponse(
            transcript=transcript,
            raw_body=b'{"provider_private":"do-not-return"}',
            media_type="application/json",
        )


def deterministic_audio_factory(paths: list[Path]):
    @contextmanager
    def factory():
        with tempfile.TemporaryDirectory(prefix="pnlab-asr-test-") as directory:
            path = Path(directory) / "synthetic.wav"
            with wave.open(str(path), "wb") as output:
                output.setnchannels(1)
                output.setsampwidth(2)
                output.setframerate(16_000)
                frames = [
                    struct.pack("<h", round(3000 * math.sin(2 * math.pi * 440 * i / 16_000)))
                    for i in range(16_000)
                ]
                output.writeframes(b"".join(frames))
            paths.append(path)
            yield path

    return factory


def verification_client(
    tmp_path: Path, adapter: FakeVerificationAdapter
) -> tuple[TestClient, MemorySecretStore, Path, list[Path]]:
    database_path = tmp_path / "library.sqlite3"
    secrets = MemorySecretStore()
    generated_paths: list[Path] = []
    app = create_app(
        database_path=database_path,
        data_root=tmp_path / "data",
        secret_store=MemorySecretStore(),
        asr_secret_store=secrets,
        asr_verification_audio_factory=deterministic_audio_factory(generated_paths),
        asr_verification_adapter_factory=lambda _credential: adapter,
    )
    return TestClient(app), secrets, database_path, generated_paths


def test_asr_profile_and_credentials_api_never_returns_secrets(tmp_path: Path) -> None:
    client, secrets, database_path = asr_client(tmp_path)
    profile = profile_by_type(client, "elevenlabs")
    profile_id = int(profile["id"])

    first_response = client.post(
        f"/api/asr/providers/{profile_id}/credentials",
        json={
            "label": "主 Key",
            "api_key": "eleven-secret-one",
            "enabled": True,
            "authorization": "must-be-ignored",
        },
    )
    second_response = client.post(
        f"/api/asr/providers/{profile_id}/credentials",
        json={"label": "备用 Key", "api_key": "eleven-secret-two", "enabled": True},
    )

    assert first_response.status_code == 201
    assert second_response.status_code == 201
    first = first_response.json()
    second = second_response.json()
    profile = client.get(f"/api/asr/providers/{profile_id}").json()
    serialized = json.dumps(profile, ensure_ascii=False)
    assert profile["ready_credential_count"] == 2
    assert all(item["has_api_key"] for item in profile["credentials"])
    for forbidden in (
        "eleven-secret-one",
        "eleven-secret-two",
        "must-be-ignored",
        "secret_account",
        "authorization",
    ):
        assert forbidden not in serialized

    with sqlite3.connect(database_path) as connection:
        accounts = [
            str(row[0])
            for row in connection.execute(
                "SELECT secret_account FROM asr_provider_credentials ORDER BY id"
            ).fetchall()
        ]
        database_dump = " ".join(connection.iterdump())
    assert accounts[0] != accounts[1]
    assert secrets.get(accounts[0]) == "eleven-secret-one"
    assert secrets.get(accounts[1]) == "eleven-secret-two"
    assert "eleven-secret-one" not in database_dump
    assert "eleven-secret-two" not in database_dump

    duplicate_update = client.put(
        f"/api/asr/providers/{profile_id}/credentials/{second['id']}",
        json={
            "label": "主 key",
            "enabled": True,
            "api_key": "must-not-replace-secret-two",
        },
    )
    assert duplicate_update.status_code == 409
    assert "must-not-replace-secret-two" not in duplicate_update.text
    assert secrets.get(accounts[1]) == "eleven-secret-two"

    updated = client.put(
        f"/api/asr/providers/{profile_id}/credentials/{second['id']}",
        json={"label": "轮换 Key", "enabled": False, "api_key": "replacement-secret"},
    )
    assert updated.status_code == 200
    assert updated.json()["label"] == "轮换 Key"
    assert updated.json()["enabled"] is False
    assert "replacement-secret" not in updated.text
    assert secrets.get(accounts[1]) == "replacement-secret"

    deleted = client.delete(f"/api/asr/providers/{profile_id}/credentials/{first['id']}")
    assert deleted.status_code == 204
    assert secrets.get(accounts[0]) is None


def test_tingwu_credential_bundle_is_atomic_and_never_returned_or_stored_in_sqlite(
    tmp_path: Path,
) -> None:
    client, secrets, database_path = asr_client(tmp_path)
    profile = profile_by_type(client, "tingwu")

    response = client.post(
        f"/api/asr/providers/{profile['id']}/credentials",
        json={
            "label": "北京主凭据",
            "access_key_id": "fixture-access-id",
            "access_key_secret": "fixture-access-secret",
            "app_key": "fixture-app-key",
            "oss_bucket": "fixture-private-bucket",
            "enabled": True,
        },
    )

    assert response.status_code == 201
    public_profile = client.get(f"/api/asr/providers/{profile['id']}").json()
    serialized = json.dumps(public_profile, ensure_ascii=False)
    assert public_profile["ready_credential_count"] == 1
    assert public_profile["credentials"][0]["has_api_key"] is True
    for forbidden in (
        "fixture-access-id",
        "fixture-access-secret",
        "fixture-app-key",
        "fixture-private-bucket",
        "secret_account",
    ):
        assert forbidden not in serialized

    with sqlite3.connect(database_path) as connection:
        account = connection.execute(
            "SELECT secret_account FROM asr_provider_credentials WHERE profile_id=?",
            (profile["id"],),
        ).fetchone()[0]
        database_dump = " ".join(connection.iterdump())
    keychain_value = secrets.get(str(account))
    assert keychain_value is not None
    assert "fixture-access-secret" in keychain_value
    assert "fixture-access-secret" not in database_dump

    incomplete = client.post(
        f"/api/asr/providers/{profile['id']}/credentials",
        json={
            "label": "不完整凭据",
            "access_key_id": "fixture-access-id-2",
            "access_key_secret": "fixture-access-secret-2",
            "app_key": "fixture-app-key-2",
        },
    )
    assert incomplete.status_code == 409
    assert "fixture-access-secret-2" not in incomplete.text


def test_asr_probe_is_configuration_only_and_never_uploads_audio(tmp_path: Path) -> None:
    client, _, _ = asr_client(tmp_path)
    profile = profile_by_type(client, "elevenlabs")
    profile_id = int(profile["id"])

    missing = client.post(f"/api/asr/providers/{profile_id}/probe")
    assert missing.status_code == 200
    assert missing.json() == {
        "status": "MISSING_CREDENTIAL",
        "message": "Add an enabled credential before paid verification.",
        "network_request_performed": False,
        "audio_uploaded": False,
        "paid_verification_required": True,
    }

    assert (
        client.post(
            f"/api/asr/providers/{profile_id}/credentials",
            json={"label": "验证 Key", "api_key": "probe-secret", "enabled": True},
        ).status_code
        == 201
    )
    configured = client.post(f"/api/asr/providers/{profile_id}/probe")
    assert configured.status_code == 200
    assert configured.json()["status"] == "CONFIGURED_UNVERIFIED"
    assert configured.json()["network_request_performed"] is False
    assert configured.json()["audio_uploaded"] is False
    assert configured.json()["paid_verification_required"] is True
    public = client.get(f"/api/asr/providers/{profile_id}").json()
    assert public["last_probe_status"] == "CONFIGURED_UNVERIFIED"
    assert "probe-secret" not in configured.text + json.dumps(public)


def test_asr_profile_crud_is_safe_and_available_adapters_can_enable(
    tmp_path: Path,
) -> None:
    client, secrets, _ = asr_client(tmp_path)
    created_response = client.post(
        "/api/asr/providers",
        json={
            "provider_type": "elevenlabs",
            "display_name": "备用 ElevenLabs",
            "base_url": "https://asr.example/v1/",
            "selected_model": "scribe_v2",
        },
    )
    assert created_response.status_code == 201
    created = created_response.json()
    assert created["builtin"] is False
    assert created["base_url"] == "https://asr.example/v1"

    credential = client.post(
        f"/api/asr/providers/{created['id']}/credentials",
        json={"label": "Custom", "api_key": "custom-secret", "enabled": True},
    )
    assert credential.status_code == 201
    enabled = client.put(
        f"/api/asr/providers/{created['id']}",
        json={
            "display_name": "备用 ElevenLabs",
            "base_url": "https://asr.example/v1",
            "selected_model": "scribe_v2",
            "enabled": True,
        },
    )
    assert enabled.status_code == 200
    assert enabled.json()["enabled"] is True

    deleted = client.delete(f"/api/asr/providers/{created['id']}")
    assert deleted.status_code == 204
    assert secrets.values == {}
    assert client.get(f"/api/asr/providers/{created['id']}").status_code == 404

    assemblyai = profile_by_type(client, "assemblyai")
    assert (
        client.post(
            f"/api/asr/providers/{assemblyai['id']}/credentials",
            json={"label": "AssemblyAI", "api_key": "planned-secret", "enabled": True},
        ).status_code
        == 201
    )
    enabled_assemblyai = client.put(
        f"/api/asr/providers/{assemblyai['id']}",
        json={
            "display_name": "AssemblyAI",
            "base_url": assemblyai["base_url"],
            "selected_model": assemblyai["selected_model"],
            "enabled": True,
        },
    )
    assert enabled_assemblyai.status_code == 200
    assert enabled_assemblyai.json()["adapter_status"] == "available"
    assert enabled_assemblyai.json()["selected_model"] == "universal-3-5-pro"
    assert "planned-secret" not in enabled_assemblyai.text


def test_asr_api_assigns_one_episode_processing_profile_without_starting_work(
    tmp_path: Path,
) -> None:
    client, _, database_path = asr_client(tmp_path)
    builtin = profile_by_type(client, "elevenlabs")
    created = client.post(
        "/api/asr/providers",
        json={"provider_type": "elevenlabs", "display_name": "Backup ElevenLabs"},
    ).json()

    for profile in (builtin, created):
        assert (
            client.post(
                f"/api/asr/providers/{profile['id']}/credentials",
                json={"label": "Fixture", "api_key": f"fixture-{profile['id']}", "enabled": True},
            ).status_code
            == 201
        )
        response = client.put(
            f"/api/asr/providers/{profile['id']}",
            json={
                "display_name": profile["display_name"],
                "base_url": profile["base_url"],
                "selected_model": profile["selected_model"],
                "enabled": True,
                "active_for_tasks": ["episode_processing"],
            },
        )
        assert response.status_code == 200

    profiles = client.get("/api/asr/providers").json()
    assigned = [
        profile for profile in profiles if "episode_processing" in profile["active_for_tasks"]
    ]
    assert [profile["id"] for profile in assigned] == [created["id"]]
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 0


def test_asr_api_rejects_duplicate_labels_without_leaking_or_orphaning_key(
    tmp_path: Path,
) -> None:
    client, secrets, _ = asr_client(tmp_path)
    profile = profile_by_type(client, "elevenlabs")
    endpoint = f"/api/asr/providers/{profile['id']}/credentials"
    assert (
        client.post(
            endpoint,
            json={"label": "Key A", "api_key": "first-secret", "enabled": True},
        ).status_code
        == 201
    )
    duplicate_secret = "duplicate-secret-must-not-leak"
    duplicate = client.post(
        endpoint,
        json={"label": "key a", "api_key": duplicate_secret, "enabled": True},
    )

    assert duplicate.status_code == 409
    assert duplicate_secret not in duplicate.text
    assert "unique" in duplicate.json()["detail"]
    assert list(secrets.values.values()) == ["first-secret"]


def test_paid_verification_requires_confirmation_and_is_idempotent(tmp_path: Path) -> None:
    adapter = FakeVerificationAdapter()
    client, _, database_path, generated_paths = verification_client(tmp_path, adapter)
    profile = profile_by_type(client, "elevenlabs")
    profile_id = int(profile["id"])
    api_key = "paid-verification-secret"
    assert (
        client.post(
            f"/api/asr/providers/{profile_id}/credentials",
            json={"label": "验证 Key", "api_key": api_key, "enabled": True},
        ).status_code
        == 201
    )

    ordinary_probe = client.post(f"/api/asr/providers/{profile_id}/probe")
    refused = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": False, "confirmation_id": "confirm-paid-0001"},
    )
    assert ordinary_probe.json()["network_request_performed"] is False
    assert refused.status_code == 400
    assert adapter.calls == 0
    assert generated_paths == []

    first = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": True, "confirmation_id": "confirm-paid-0001"},
    )
    assert first.status_code == 200
    payload = first.json()
    serialized = json.dumps(payload, ensure_ascii=False)
    assert payload["status"] == "SUCCEEDED"
    assert payload["attempt"] == 1
    assert payload["deduplicated"] is False
    assert payload["requested_language"] == "zh"
    assert payload["detected_language"] == "zho"
    assert payload["network_request_performed"] is True
    assert payload["audio_uploaded"] is True
    assert payload["provider_request_id_hint"] == "…abcdef"
    assert payload["capabilities"] == {
        "segment_timestamps": True,
        "speaker_diarization": True,
        "word_timestamps": True,
    }
    assert payload["word_count"] == 1
    assert payload["segment_count"] == 1
    assert payload["speaker_count"] == 1
    for forbidden in (
        api_key,
        "provider-request-abcdef",
        "do-not-return",
        "provider_request_id_sha256",
    ):
        assert forbidden not in serialized
    assert generated_paths and all(not path.exists() for path in generated_paths)

    repeated = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": True, "confirmation_id": "confirm-paid-0001"},
    )
    assert repeated.status_code == 200
    assert repeated.json()["id"] == payload["id"]
    assert repeated.json()["deduplicated"] is True
    assert adapter.calls == 1
    assert adapter.close_calls == 1

    rerun = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": True, "confirmation_id": "confirm-paid-0002"},
    )
    assert rerun.status_code == 200
    assert rerun.json()["attempt"] == 2
    assert rerun.json()["processing_job_id"] == payload["processing_job_id"]
    assert adapter.calls == 2
    assert adapter.close_calls == 2
    with sqlite3.connect(database_path) as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 2

    listed = client.get(f"/api/asr/providers/{profile_id}/verification-runs")
    fetched = client.get(f"/api/asr/providers/verification-runs/{payload['id']}")
    assert listed.status_code == 200
    assert [item["attempt"] for item in listed.json()] == [2, 1]
    assert fetched.status_code == 200
    assert fetched.json()["id"] == payload["id"]


def test_paid_verification_unknown_stops_without_automatic_failover(tmp_path: Path) -> None:
    adapter = FakeVerificationAdapter(
        ASRProviderError(
            "request outcome unknown",
            category=ASRErrorCategory.TRANSIENT,
            request_outcome=ASRRequestOutcome.UNKNOWN,
        )
    )
    client, _, _, _ = verification_client(tmp_path, adapter)
    profile = profile_by_type(client, "elevenlabs")
    profile_id = int(profile["id"])
    for label, key in (("A", "unknown-key-a"), ("B", "unknown-key-b")):
        assert (
            client.post(
                f"/api/asr/providers/{profile_id}/credentials",
                json={"label": label, "api_key": key, "enabled": True},
            ).status_code
            == 201
        )

    response = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": True, "confirmation_id": "confirm-unknown-0001"},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "STOPPED"
    assert response.json()["request_outcome"] == "unknown"
    assert response.json()["safe_to_failover"] is False
    assert adapter.calls == 1
    assert adapter.close_calls == 1
    credentials = client.get(f"/api/asr/providers/{profile_id}").json()["credentials"]
    assert all(item["enabled"] for item in credentials)
    assert all(item["cooldown_until"] is None for item in credentials)

    repeated = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": True, "confirmation_id": "confirm-unknown-0001"},
    )
    assert repeated.json()["deduplicated"] is True
    assert adapter.calls == 1


def test_rejected_rate_limit_records_failover_fact_but_never_resubmits(tmp_path: Path) -> None:
    adapter = FakeVerificationAdapter(
        ASRProviderError(
            "HTTP 429",
            category=ASRErrorCategory.RATE_LIMITED,
            request_outcome=ASRRequestOutcome.REJECTED,
            retry_after_seconds=120,
        )
    )
    client, _, _, _ = verification_client(tmp_path, adapter)
    profile = profile_by_type(client, "elevenlabs")
    profile_id = int(profile["id"])
    for label, key in (("A", "rate-key-a"), ("B", "rate-key-b")):
        client.post(
            f"/api/asr/providers/{profile_id}/credentials",
            json={"label": label, "api_key": key, "enabled": True},
        )

    response = client.post(
        f"/api/asr/providers/{profile_id}/paid-verification",
        json={"confirm_paid": True, "confirmation_id": "confirm-rate-limit-01"},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "FAILED"
    assert response.json()["request_outcome"] == "rejected"
    assert response.json()["safe_to_failover"] is True
    assert adapter.calls == 1
    assert adapter.close_calls == 1
