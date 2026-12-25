from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore, load_or_create_secret
from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.asr.pool_monitor import ASRPoolMonitor, credential_loader
from podcast_news_lab.db import Database

SECRET = "fixture-monitor-credential-never-publish"
PRIVATE = "fixture-private-url-key-error-and-notes"
HEALTH = {
    "status": "ok",
    "total_accounts": 1,
    "ready_accounts": 1,
    "total_remaining_credits_usd": 20.5,
    "total_remaining_duration_u35_pro_display": "89h 8m",
}
ACCOUNT = {
    "id": 1,
    "label": "Pool account 1",
    "provider": "assemblyai",
    "quota_unit": "usd",
    "enabled": True,
    "status": "ready",
    "remaining_credits_usd": 20.5,
    "remaining_duration_display": "89h 8m",
    "used_seconds": 60,
    "in_flight_count": 0,
    "completed_jobs_count": 1,
    "failed_jobs_count": 0,
    "key_hint": PRIVATE,
    "api_key": PRIVATE,
    "notes": PRIVATE,
    "recent_events": [{"message": PRIVATE}],
    "last_error": PRIVATE,
}
JOB = {
    "transcript_id": "job-1",
    "account_id": 1,
    "account_label": "Pool account 1",
    "provider": "assemblyai",
    "quota_unit": "usd",
    "status": "completed",
    "audio_duration_seconds": 60,
    "billed_credits_usd": 0.0038,
    "created_at": "2026-11-11T01:00:00+00:00",
    "updated_at": "2026-11-11T01:01:00+00:00",
    "audio_url": PRIVATE,
    "error_message": PRIVATE,
    "upstream_headers": {"token": PRIVATE},
}


def client_for(tmp_path, monitor, *, role="admin", hosted=True):
    db = tmp_path / "db.sqlite3"
    app = create_app(
        database_path=db,
        data_root=tmp_path,
        secret_store=MemorySecretStore(),
        asr_secret_store=MemorySecretStore(),
        hosted_accounts=HostedAccountsConfig(mailer=None, cookie_secure=False) if hosted else None,
        asr_pool_monitor=monitor,
    )
    client = TestClient(app)
    if role and hosted:
        accounts = AccountService(
            AccountStore(Database(db)),
            secret=load_or_create_secret(tmp_path / "secrets/auth-key"),
            mailer=None,
        )
        email = f"{role}@example.test"
        accounts.invite(email, role=role)
        code = accounts.issue_code(email)
        assert (
            client.post("/api/auth/verify", json={"email": email, "code": code}).status_code == 200
        )
    return client


def test_admin_reads_only_selected_fields_with_server_credential(tmp_path):
    calls = []

    def gateway(request):
        calls.append(request)
        assert request.method == "GET" and request.url.host == "127.0.0.1"
        assert request.headers["x-admin-token"] == SECRET
        data = {"/health": HEALTH, "/api/admin/accounts": [ACCOUNT], "/api/admin/jobs": [JOB]}[
            request.url.path
        ]
        return httpx.Response(200, json=data)

    monitor = ASRPoolMonitor(lambda: SECRET, transport=httpx.MockTransport(gateway))
    client = client_for(tmp_path, monitor)
    response = client.get("/api/admin/asr-pool?url=https://untrusted.example/admin")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["health"] == HEALTH
    assert response.json()["accounts"][0]["label"] == "Pool account 1"
    assert len(response.json()["jobs"]) == 1
    assert PRIVATE not in response.text and SECRET not in response.text
    assert [r.url.path for r in calls] == ["/health", "/api/admin/accounts", "/api/admin/jobs"]
    assert dict(calls[-1].url.params) == {"limit": "20"}
    assert client.post("/api/admin/asr-pool").status_code == 405
    assert len(calls) == 3


@pytest.mark.parametrize(
    "role,hosted,status", [(None, True, 401), ("member", True, 403), (None, False, 403)]
)
def test_non_admin_never_reads_credentials_or_gateway(tmp_path, role, hosted, status):
    def forbidden():
        pytest.fail("Unauthorized request reached the credential boundary")

    client = client_for(tmp_path, ASRPoolMonitor(forbidden), role=role, hosted=hosted)
    assert client.get("/api/admin/asr-pool").status_code == status


def test_unconfigured_pool_is_explicit_without_network(tmp_path):
    client = client_for(tmp_path, ASRPoolMonitor())
    result = client.get("/api/admin/asr-pool").json()
    assert result["configured"] is False and result["health"] is None
    assert result["accounts"] == result["jobs"] == []


@pytest.mark.parametrize("failure", ["timeout", "unauthorized", "redirect", "invalid", "oversized"])
def test_gateway_failures_are_bounded_and_do_not_expose_payloads(tmp_path, caplog, failure):
    calls = []

    def gateway(request):
        calls.append(request)
        if failure == "timeout":
            raise httpx.ReadTimeout(SECRET)
        if failure == "unauthorized":
            return httpx.Response(401, text=SECRET)
        if failure == "redirect":
            return httpx.Response(302, headers={"Location": "https://untrusted.example/" + SECRET})
        if failure == "oversized":
            return httpx.Response(200, content=(PRIVATE * 100_000).encode())
        return httpx.Response(200, json={"status": SECRET})

    client = client_for(
        tmp_path, ASRPoolMonitor(lambda: SECRET, transport=httpx.MockTransport(gateway))
    )
    response = client.get("/api/admin/asr-pool")
    assert response.status_code == 503
    assert response.json()["detail"] == "ASR 服务暂时不可用，请稍后刷新。"
    assert SECRET not in response.text + caplog.text and PRIVATE not in response.text + caplog.text
    assert len(calls) == 1, "do not retry or follow credential-bearing redirects"


def test_credential_is_read_only_from_fixed_systemd_filename(tmp_path):
    assert credential_loader(None)() is None
    assert credential_loader(str(tmp_path))() is None
    path = tmp_path / "asr-pool-admin"
    path.write_text(SECRET)
    assert credential_loader(str(tmp_path))() == SECRET
    path.write_text(json.dumps({"token": SECRET}) + "\nextra")
    with pytest.raises(ValueError):
        credential_loader(str(tmp_path))()
