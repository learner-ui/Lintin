from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import SESSION_COOKIE, AccountService, AccountStore
from podcast_news_lab.accounts.service import (
    LoginCodeInvalid,
    LoginRateLimited,
    MailUnavailable,
)
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database


class RecordingMailer:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        self.sent.append((email, code))


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 10, 25, 12, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **delta) -> None:
        self.now += timedelta(**delta)


@pytest.fixture
def service(tmp_path):
    database = Database(tmp_path / "accounts.sqlite3")
    database.migrate()
    mailer = RecordingMailer()
    clock = Clock()
    account_service = AccountService(
        AccountStore(database), secret=b"k" * 32, mailer=mailer, clock=clock
    )
    return account_service, mailer, clock, database


def test_invited_email_logs_in_once_and_secrets_are_only_stored_hashed(service):
    accounts, mailer, _, database = service
    accounts.invite("Friend@Example.com")
    accounts.request_code(" friend@example.com ", requester="203.0.113.5")
    ((email, code),) = mailer.sent
    assert email == "friend@example.com"
    token, user = accounts.verify_code("FRIEND@example.com", code)
    assert user.status == "active"
    assert accounts.session_user(token).email == "friend@example.com"
    with pytest.raises(LoginCodeInvalid):
        accounts.verify_code("friend@example.com", code)
    with database.connect() as connection:
        stored = " ".join(
            str(value)
            for table in ("auth_login_codes", "auth_sessions")
            for row in connection.execute(f"SELECT * FROM {table}")
            for value in tuple(row)
        )
    assert code not in stored and token not in stored and "203.0.113.5" not in stored


def test_uninvited_or_disabled_addresses_get_no_code_and_no_distinguishing_error(service):
    accounts, mailer, clock, _ = service
    accounts.request_code("stranger@example.com", requester=None)
    accounts.invite("gone@example.com")
    accounts.disable("gone@example.com")
    accounts.request_code("gone@example.com", requester=None)
    assert mailer.sent == []
    with pytest.raises(LoginCodeInvalid):
        accounts.verify_code("stranger@example.com", "123456")


def test_wrong_codes_lock_the_code_and_expiry_is_enforced(service):
    accounts, mailer, clock, _ = service
    accounts.invite("friend@example.com")
    accounts.request_code("friend@example.com", requester=None)
    code = mailer.sent[-1][1]
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(5):
        with pytest.raises(LoginCodeInvalid):
            accounts.verify_code("friend@example.com", wrong)
    with pytest.raises(LoginCodeInvalid):
        accounts.verify_code("friend@example.com", code)
    clock.advance(minutes=2)
    accounts.request_code("friend@example.com", requester=None)
    clock.advance(minutes=11)
    with pytest.raises(LoginCodeInvalid):
        accounts.verify_code("friend@example.com", mailer.sent[-1][1])


def test_code_requests_are_rate_limited_per_address(service):
    accounts, mailer, clock, _ = service
    accounts.invite("friend@example.com")
    accounts.request_code("friend@example.com", requester=None)
    with pytest.raises(LoginRateLimited):
        accounts.request_code("friend@example.com", requester=None)
    for _ in range(4):
        clock.advance(minutes=2)
        accounts.request_code("friend@example.com", requester=None)
    clock.advance(minutes=2)
    with pytest.raises(LoginRateLimited):
        accounts.request_code("friend@example.com", requester=None)
    assert len(mailer.sent) == 5


def test_sessions_expire_slide_and_end_on_logout_or_disable(service):
    accounts, mailer, clock, _ = service
    accounts.invite("friend@example.com")
    accounts.request_code("friend@example.com", requester=None)
    token, _ = accounts.verify_code("friend@example.com", mailer.sent[-1][1])
    clock.advance(days=20)
    assert accounts.session_user(token) is not None
    clock.advance(days=20)
    assert accounts.session_user(token) is not None, "activity extends the session"
    clock.advance(days=31)
    assert accounts.session_user(token) is None
    clock.advance(minutes=2)
    accounts.request_code("friend@example.com", requester=None)
    token, _ = accounts.verify_code("friend@example.com", mailer.sent[-1][1])
    accounts.logout(token)
    assert accounts.session_user(token) is None
    clock.advance(minutes=2)
    accounts.request_code("friend@example.com", requester=None)
    token, _ = accounts.verify_code("friend@example.com", mailer.sent[-1][1])
    accounts.disable("friend@example.com")
    assert accounts.session_user(token) is None


def test_failed_delivery_removes_the_code_and_missing_mail_is_reported(service, tmp_path):
    accounts, _, _, database = service

    class BrokenMailer:
        def send_login_code(self, email, code, *, minutes):
            raise OSError("smtp down")

    accounts.mailer = BrokenMailer()
    accounts.invite("friend@example.com")
    with pytest.raises(MailUnavailable):
        accounts.request_code("friend@example.com", requester=None)
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM auth_login_codes").fetchone()[0] == 0
    accounts.mailer = None
    with pytest.raises(MailUnavailable):
        accounts.request_code("friend@example.com", requester=None)


def _hosted_client(tmp_path, mailer):
    app = create_app(
        database_path=tmp_path / "hosted.sqlite3",
        data_root=tmp_path / "data",
        hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=True),
    )
    return TestClient(app, base_url="https://testserver")


def _login(client, mailer, email):
    assert client.post("/api/auth/request-code", json={"email": email}).status_code == 202
    response = client.post("/api/auth/verify", json={"email": email, "code": mailer.sent[-1][1]})
    assert response.status_code == 200, response.text
    return response


def test_hosted_api_requires_a_session_except_public_probes(tmp_path):
    mailer = RecordingMailer()
    with _hosted_client(tmp_path, mailer) as client:
        assert client.get("/api/health").status_code == 200
        for path in ("/api/episodes", "/api/ai/providers", "/openapi.json", "/docs"):
            assert client.get(path).status_code == 401, path
        assert client.post("/api/lists", json={"name": "x"}).status_code == 401
        me = client.get("/api/auth/me")
        assert me.status_code == 401 and me.json()["mode"] == "hosted"
        # The response is identical whether or not the address is invited.
        assert client.post(
            "/api/auth/request-code", json={"email": "stranger@example.com"}
        ).json() == {"status": "sent_if_invited"}
        assert mailer.sent == []


def test_hosted_login_cookie_admin_routes_and_logout(tmp_path):
    mailer = RecordingMailer()
    with _hosted_client(tmp_path, mailer) as client:
        accounts = AccountService(
            AccountStore(Database(tmp_path / "hosted.sqlite3")), secret=b"x" * 32, mailer=None
        )
        accounts.invite("owner@example.com", role="admin")
        accounts.invite("friend@example.com")
        response = _login(client, mailer, "owner@example.com")
        cookie = response.headers["set-cookie"]
        assert SESSION_COOKIE in cookie and "HttpOnly" in cookie and "Secure" in cookie
        assert "samesite=lax" in cookie.lower()
        assert response.json()["user"]["role"] == "admin"
        assert client.get("/api/auth/me").json()["user"]["email"] == "owner@example.com"
        assert client.get("/api/episodes").status_code == 200
        users = client.get("/api/admin/users").json()["users"]
        assert {user["email"] for user in users} == {"owner@example.com", "friend@example.com"}
        assert (
            client.post("/api/admin/users", json={"email": "new@example.com"}).json()["user"][
                "status"
            ]
            == "invited"
        )
        assert (
            client.post("/api/admin/users/disable", json={"email": "owner@example.com"}).status_code
            == 400
        )
        assert client.post("/api/auth/logout").status_code == 200
        assert client.get("/api/episodes").status_code == 401

    with _hosted_client(tmp_path, mailer) as member:
        _login(member, mailer, "friend@example.com")
        assert member.get("/api/admin/users").status_code == 403
        assert member.post("/api/admin/users", json={"email": "x@example.com"}).status_code == 403
        assert member.get("/api/admin/credits").status_code == 403
        assert member.post("/api/admin/users/1/credits", json={"balance": 9}).status_code == 403


def test_admin_lists_members_with_balances_and_sets_credits(tmp_path):
    mailer = RecordingMailer()
    with _hosted_client(tmp_path, mailer) as admin:
        accounts = AccountService(
            AccountStore(Database(tmp_path / "hosted.sqlite3")), secret=b"x" * 32, mailer=None
        )
        accounts.invite("owner@example.com", role="admin")
        _login(admin, mailer, "owner@example.com")
        invited = admin.post("/api/admin/users", json={"email": "Tester@Example.com"}).json()
        invited = invited["user"]
        assert invited["email"] == "tester@example.com" and invited["status"] == "invited"
        assert invited["last_login_at"] is None

        response = admin.post(f"/api/admin/users/{invited['id']}/credits", json={"balance": 1000})
        assert response.json() == {"user_id": invited["id"], "previous": 100, "balance": 1000}
        balances = admin.get("/api/admin/credits").json()["balances"]
        assert balances[str(invited["id"])] == 1000
        assert admin.post("/api/admin/users/999/credits", json={"balance": 5}).status_code == 404
        assert admin.post(
            f"/api/admin/users/{invited['id']}/credits", json={"balance": -1}
        ).status_code == 422

        # Disabling and inviting again restores access with the same balance.
        assert admin.post("/api/admin/users/disable", json={"email": "tester@example.com"}).json()
        users = {user["email"]: user for user in admin.get("/api/admin/users").json()["users"]}
        assert users["tester@example.com"]["status"] == "disabled"
        restored = admin.post("/api/admin/users", json={"email": "tester@example.com"}).json()
        assert restored["user"]["status"] == "invited"
        assert admin.get("/api/admin/credits").json()["balances"][str(invited["id"])] == 1000


def test_only_admins_change_providers_while_members_still_read_them(tmp_path):
    mailer = RecordingMailer()
    accounts = AccountService(
        AccountStore(Database(tmp_path / "hosted.sqlite3")), secret=b"x" * 32, mailer=None
    )
    # A draft with a public plain-HTTP URL fails validation before any secret is touched.
    draft = {"base_url": "http://example.com/v1", "api_key": "k"}
    writes = [
        ("post", "/api/ai/providers", {"json": {}}),
        ("put", "/api/ai/providers/1", {"json": {}}),
        ("delete", "/api/ai/providers/1", {}),
        ("post", "/api/ai/providers/1/activate", {}),
        ("put", "/api/ai/settings", {"json": {}}),
        ("post", "/api/ai/models", {}),
        ("post", "/api/ai/models/preview", {"json": draft}),
        ("post", "/api/ai/test", {}),
        ("post", "/api/asr/providers", {"json": {}}),
        ("post", "/api/asr/providers/1/credentials", {"json": {}}),
        ("post", "/api/asr/providers/1/probe", {}),
    ]
    with _hosted_client(tmp_path, mailer) as member:
        accounts.invite("owner@example.com", role="admin")
        accounts.invite("friend@example.com")
        _login(member, mailer, "friend@example.com")
        assert member.get("/api/ai/providers").status_code == 200
        assert member.get("/api/ai/settings").status_code == 200
        assert member.get("/api/asr/providers").status_code == 200
        for method, path, kwargs in writes:
            response = getattr(member, method)(path, **kwargs)
            assert response.status_code == 403, (method, path)
            assert "管理员" in response.json()["detail"]

        assert member.get("/api/asr/providers/verification-runs/x").status_code == 403
        assert member.get("/api/ai/providers/1/keys").status_code == 403
        # A public server publishes no API map, even to signed-in users.
        assert member.get("/openapi.json").status_code == 404
        assert member.get("/docs").status_code == 404
        with Database(tmp_path / "hosted.sqlite3").connect() as connection:
            connection.execute("UPDATE ai_providers SET base_url='https://llm.example/v1'")
        assert {item["base_url"] for item in member.get("/api/ai/providers").json()} == {""}
        assert member.get("/api/ai/settings").json()["base_url"] == ""
        asr = member.get("/api/asr/providers").json()
        assert asr and all(p["base_url"] == "" and p["credentials"] == [] for p in asr)

    with _hosted_client(tmp_path, mailer) as admin:
        _login(admin, mailer, "owner@example.com")
        assert admin.get("/api/ai/settings").json()["base_url"] == "https://llm.example/v1"
        assert any(p["base_url"] for p in admin.get("/api/asr/providers").json())
        assert admin.post("/api/ai/models/preview", json=draft).status_code == 400
        assert admin.put("/api/ai/providers/999", json={}).status_code == 422
        assert admin.delete("/api/ai/providers/999").status_code == 404


def test_local_mode_has_no_login_and_reports_local_identity(tmp_path):
    with TestClient(create_app(tmp_path / "local.sqlite3", tmp_path / "data")) as client:
        assert client.get("/api/auth/me").json() == {"mode": "local", "user": None}
        assert client.get("/api/episodes").status_code == 200
        assert client.post("/api/auth/request-code", json={"email": "a@b.co"}).status_code in {
            404,
            405,
        }


def test_smtp_mailer_uses_ssl_login_and_encodes_the_sender_name(monkeypatch):
    import smtplib

    from podcast_news_lab.accounts import SmtpMailer

    sent = {}

    class FakeSSL:
        def __init__(self, host, port, timeout, context):
            sent["endpoint"] = (host, port)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def login(self, username, password):
            sent["login"] = (username, password)

        def send_message(self, message):
            sent["message"] = message

    monkeypatch.setattr(smtplib, "SMTP_SSL", FakeSSL)
    SmtpMailer(
        host="smtp.example.com",
        port=465,
        username="noreply@example.com",
        sender="聆听 <noreply@example.com>",
        password="synthetic",
    ).send_login_code("friend@example.com", "123456", minutes=10)
    message = sent["message"]
    assert sent["endpoint"] == ("smtp.example.com", 465)
    assert sent["login"] == ("noreply@example.com", "synthetic")
    assert message["To"] == "friend@example.com"
    assert "noreply@example.com" in message["From"] and "123456" in message["Subject"]
    assert message.as_string().isascii(), "headers and body must be transfer-encoded"
    assert "123456" in message.get_content()
