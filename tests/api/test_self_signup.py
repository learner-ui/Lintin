"""Self signup with the one-time 200-credit grant (ADR 0001 游客预览).

Transaction rules under test: at most one account and one grant per email even
under concurrency; invited, legacy and disabled accounts keep their balances; the
site-wide daily budgets block new signups without touching member logins.
"""

from __future__ import annotations

import threading
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore
from podcast_news_lab.accounts.credits_store import BEIJING_TZ, CreditsStore
from podcast_news_lab.accounts.service import (
    LoginCodeInvalid,
    LoginRateLimited,
    MailUnavailable,
    SignupUnavailable,
)
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database


class RecordingMailer:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []
        self.fail = False

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        if self.fail:
            raise OSError("smtp down")
        self.sent.append((email, code))


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 11, 3, 9, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **delta) -> None:
        self.now = self.now + timedelta(**delta)


def _service(
    tmp_path,
    *,
    self_signup: bool = True,
    code_cap: int = 100,
    account_cap: int = 50,
    mailer: RecordingMailer | None = None,
):
    database = Database(tmp_path / "signup.sqlite3")
    database.migrate()
    mailer = mailer or RecordingMailer()
    service = AccountService(
        AccountStore(database),
        secret=b"k" * 32,
        mailer=mailer,
        clock=Clock(),
        self_signup=self_signup,
        signup_daily_code_cap=code_cap,
        signup_daily_account_cap=account_cap,
    )
    return service, mailer, database


def _email_id(database: Database, email: str) -> int:
    with database.connect() as connection:
        return int(connection.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()[0])


@pytest.mark.parametrize(("day", "balance"), [(25, 201), (26, 202)])
def test_self_signup_grants_200_once_with_ledger(tmp_path, monkeypatch, day, balance):
    # Friday and Saturday in the server's check-in timezone.
    fixed = datetime(2026, 12, day, 12, tzinfo=BEIJING_TZ)
    monkeypatch.setattr("podcast_news_lab.accounts.credits_store._now_beijing", lambda: fixed)
    service, mailer, database = _service(tmp_path)
    service.request_code("new@example.com", requester="203.0.113.9")
    ((email, code),) = mailer.sent
    assert email == "new@example.com"
    token, user = service.verify_code("NEW@example.com ", code)
    assert user.role == "member" and user.status == "active"
    assert service.session_user(token) is not None
    credits = CreditsStore(database)
    account = credits.get_or_create(user.id)
    assert account["balance"] == 200 and account["total_earned"] == 200
    grants = credits.entries(action_type="initial_grant", reference_like="self_signup:%")
    assert len(grants) == 1 and grants[0]["amount"] == 200
    assert grants[0]["balance_after"] == 200 and grants[0]["user_id"] == user.id
    with database.connect() as connection:
        source = connection.execute(
            "SELECT signup_source FROM users WHERE id=?", (user.id,)
        ).fetchone()[0]
        purpose = connection.execute(
            "SELECT purpose FROM auth_login_codes WHERE email='new@example.com'"
        ).fetchone()[0]
    assert source == "self_signup" and purpose == "signup"
    # Reading credits again must never re-grant.
    assert credits.get_or_create(user.id)["balance"] == 200
    assert credits.checkin(user.id)[2]["balance"] == balance
    accepted, _, subsequent = credits.checkin(user.id)
    assert not accepted and subsequent["balance"] == balance


def test_signup_code_cannot_register_after_switch_is_disabled(tmp_path):
    service, mailer, database = _service(tmp_path)
    service.request_code("switch@example.test", requester=None)
    service.self_signup = False
    with pytest.raises(SignupUnavailable):
        service.verify_code("switch@example.test", mailer.sent[-1][1])
    assert service.store.user_by_email("switch@example.test") is None
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM credit_transactions").fetchone()[0] == 0


def test_signup_daily_mail_cap_does_not_reset_after_one_hour(tmp_path):
    service, mailer, _ = _service(tmp_path, code_cap=1)
    service.request_code("first@example.test", requester=None)
    service.clock.advance(hours=2)
    with pytest.raises(LoginRateLimited):
        service.request_code("later@example.test", requester=None)
    service.clock.advance(days=1)
    service.request_code("tomorrow@example.test", requester=None)
    assert len(mailer.sent) == 2


def test_concurrent_signup_mails_reserve_one_site_budget_slot(tmp_path):
    service, mailer, _ = _service(tmp_path, code_cap=1)
    barrier = threading.Barrier(4)
    results = []

    def request(index):
        barrier.wait()
        try:
            service.request_code(f"parallel{index}@example.test", requester=str(index))
            results.append("sent")
        except LoginRateLimited:
            results.append("limited")

    threads = [threading.Thread(target=request, args=(index,)) for index in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert sorted(results) == ["limited", "limited", "limited", "sent"]
    assert len(mailer.sent) == 1


def test_signup_transaction_failure_preserves_code_and_retry_grants_once(tmp_path):
    import sqlite3

    service, mailer, database = _service(tmp_path)
    service.request_code("rollback@example.test", requester=None)
    code = mailer.sent[-1][1]
    with database.transaction() as connection:
        connection.execute(
            "CREATE TRIGGER fail_grant BEFORE INSERT ON credit_transactions "
            "BEGIN SELECT RAISE(ABORT, 'injected grant failure'); END"
        )
    with pytest.raises((LoginCodeInvalid, sqlite3.IntegrityError)):
        service.verify_code("rollback@example.test", code)
    assert service.store.user_by_email("rollback@example.test") is None
    assert service.store.open_code("rollback@example.test", service.clock().isoformat()) is not None
    with database.transaction() as connection:
        connection.execute("DROP TRIGGER fail_grant")
    _, user = service.verify_code("rollback@example.test", code)
    assert CreditsStore(database).get_or_create(user.id)["balance"] == 200
    assert len(CreditsStore(database).entries(action_type="initial_grant", reference_like="%")) == 1


def test_signup_code_is_single_use_and_wrong_codes_lock(tmp_path):
    service, mailer, _ = _service(tmp_path)
    service.request_code("new@example.com", requester=None)
    code = mailer.sent[-1][1]
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(5):
        with pytest.raises(LoginCodeInvalid):
            service.verify_code("new@example.com", wrong)
    with pytest.raises(LoginCodeInvalid):
        service.verify_code("new@example.com", code)
    with pytest.raises(LoginCodeInvalid):
        service.verify_code("new@example.com", "999999")


def test_existing_legacy_invited_and_disabled_accounts_keep_their_rules(tmp_path):
    service, mailer, database = _service(tmp_path)
    credits = CreditsStore(database)
    # Invited with an admin-set balance: no 200 stacking on login.
    invited = service.invite("friend@example.com")
    credits.apply(invited.id, amount=500, action_type="manual_adjustment", title="管理员发放")
    service.request_code("friend@example.com", requester=None)
    service.verify_code("friend@example.com", mailer.sent[-1][1])
    assert credits.get_or_create(invited.id)["balance"] == 600
    # A legacy account (created before the column existed) lazily receives the
    # historical 100, never the new 200.
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO users(email, role, status, created_at, signup_source) "
            "VALUES ('old@example.com', 'member', 'invited', '2026-10-01T00:00:00+00:00', "
            "'legacy')"
        )
    service.request_code("old@example.com", requester=None)
    service.verify_code("old@example.com", mailer.sent[-1][1])
    assert credits.get_or_create(_email_id(database, "old@example.com"))["balance"] == 100
    # Disabled accounts neither receive signup codes nor revive via case variants,
    # while unknown addresses still get signup codes (self signup is on here).
    service.disable("friend@example.com")
    sent_before = len(mailer.sent)
    service.request_code("FRIEND@Example.com", requester=None)
    assert len(mailer.sent) == sent_before
    service.request_code("stranger@example.com", requester=None)
    assert len(mailer.sent) == sent_before + 1
    with pytest.raises(LoginCodeInvalid):
        service.verify_code("friend@example.com", "123456")


def test_account_cap_blocks_grant_without_consuming_the_code(tmp_path):
    service, mailer, database = _service(tmp_path, account_cap=1)
    service.clock.now = datetime(2026, 11, 3, 23, 55, tzinfo=UTC)
    service.request_code("first@example.com", requester=None)
    service.verify_code("first@example.com", mailer.sent[0][1])
    # The day's account budget is spent; a new address still gets a code (the mail
    # budget is separate), but verifying refuses before consuming it.
    service.request_code("second@example.com", requester=None)
    second_code = mailer.sent[-1][1]
    with pytest.raises(SignupUnavailable):
        service.verify_code("second@example.com", second_code)
    with database.connect() as connection:
        consumed, attempts = connection.execute(
            "SELECT consumed_at, attempts FROM auth_login_codes WHERE email='second@example.com'"
        ).fetchone()
        users = connection.execute(
            "SELECT COUNT(*) FROM users WHERE email='second@example.com'"
        ).fetchone()[0]
    assert consumed is None and attempts == 0 and users == 0
    # Existing members keep logging in regardless of signup budgets.
    service.invite("friend@example.com")
    service.request_code("friend@example.com", requester=None)
    service.verify_code("friend@example.com", mailer.sent[-1][1])
    # Within the code's TTL the day flips, the budget resets, and the same code
    # completes the signup with its grant.
    service.clock.advance(minutes=9)
    _, user = service.verify_code("second@example.com", second_code)
    assert CreditsStore(database).get_or_create(user.id)["balance"] == 200


def test_signup_mail_budget_is_site_wide_and_per_requester(tmp_path):
    service, mailer, _ = _service(tmp_path, code_cap=2)
    service.request_code("a@example.com", requester="203.0.113.1")
    service.request_code("b@example.com", requester="203.0.113.2")
    with pytest.raises(LoginRateLimited):
        service.request_code("c@example.com", requester="203.0.113.3")
    service.invite("friend@example.com")
    service.request_code("friend@example.com", requester="203.0.113.3"), "logins unaffected"
    with pytest.raises(LoginRateLimited):
        service.request_code("d@example.com", requester="203.0.113.1"), "requester cap"


def test_mail_failure_leaves_no_code_and_no_grant(tmp_path):
    mailer = RecordingMailer()
    mailer.fail = True
    service, _, database = _service(tmp_path, mailer=mailer)
    with pytest.raises(MailUnavailable):
        service.request_code("new@example.com", requester=None)
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM auth_login_codes").fetchone()[0] == 0
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM users WHERE email='new@example.com'"
            ).fetchone()[0]
            == 0
        )


def test_concurrent_verifies_of_one_code_create_one_account_and_grant(tmp_path):
    service, mailer, database = _service(tmp_path)
    service.request_code("race@example.com", requester=None)
    code = mailer.sent[-1][1]
    results: list[tuple[str, int | None]] = []
    barrier = threading.Barrier(4)

    def attempt() -> None:
        barrier.wait()
        try:
            _, user = service.verify_code("race@example.com", code)
            results.append(("ok", user.id))
        except LoginCodeInvalid:
            results.append(("invalid", None))

    threads = [threading.Thread(target=attempt) for _ in range(4)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    winners = [user_id for status, user_id in results if status == "ok"]
    assert len(winners) == 1, results
    credits = CreditsStore(database)
    grants = credits.entries(action_type="initial_grant", reference_like="self_signup:%")
    assert len(grants) == 1 and grants[0]["amount"] == 200
    with database.connect() as connection:
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM users WHERE email='race@example.com'"
            ).fetchone()[0]
            == 1
        )


def test_parallel_distinct_signups_each_get_one_grant(tmp_path):
    service, mailer, database = _service(tmp_path)
    emails = ["a@example.com", "b@example.com", "c@example.com", "d@example.com"]
    for email in emails:
        service.request_code(email, requester=None)
    codes = dict(mailer.sent[-4:])
    results: list[int] = []
    barrier = threading.Barrier(4)

    def attempt(email: str) -> None:
        barrier.wait()
        _, user = service.verify_code(email, codes[email])
        results.append(user.id)

    threads = [threading.Thread(target=attempt, args=(email,)) for email in emails]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(set(results)) == 4
    credits = CreditsStore(database)
    for user_id in results:
        assert credits.get_or_create(user_id)["balance"] == 200
    grants = credits.entries(action_type="initial_grant", reference_like="self_signup:%")
    assert len(grants) == 4


def test_hosted_http_signup_flow_and_me_flag(tmp_path):
    mailer = RecordingMailer()
    app = create_app(
        database_path=tmp_path / "hosted.sqlite3",
        data_root=tmp_path / "data",
        hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=True, self_signup=True),
    )
    with TestClient(app, base_url="https://testserver") as client:
        me = client.get("/api/auth/me")
        assert me.status_code == 401 and me.json()["self_signup"] is True
        # The response stays identical for invited and unknown addresses.
        assert client.post(
            "/api/auth/request-code", json={"email": "nobody@example.com"}
        ).json() == {"status": "sent_if_invited"}
        assert len(mailer.sent) == 1
        verified = client.post(
            "/api/auth/verify",
            json={"email": "nobody@example.com", "code": mailer.sent[-1][1]},
        )
        assert verified.status_code == 200
        assert verified.json()["user"]["role"] == "member"
        summary = client.get("/api/user/credits")
        assert summary.status_code == 200
        assert summary.json()["credits"]["balance"] == 200
        # Code reuse fails over HTTP as well.
        assert (
            client.post(
                "/api/auth/verify",
                json={"email": "nobody@example.com", "code": mailer.sent[-1][1]},
            ).status_code
            == 400
        )


def test_signup_off_by_default_keeps_invite_only_behavior(tmp_path):
    service, mailer, database = _service(tmp_path, self_signup=False)
    service.request_code("stranger@example.com", requester=None)
    assert mailer.sent == [], "unknown addresses stay silent when signup is off"
    service.invite("friend@example.com")
    service.request_code("friend@example.com", requester=None)
    _, user = service.verify_code("friend@example.com", mailer.sent[-1][1])
    with database.connect() as connection:
        source = connection.execute(
            "SELECT signup_source FROM users WHERE id=?", (user.id,)
        ).fetchone()[0]
    assert source == "admin_invite"

    app = create_app(
        database_path=tmp_path / "hosted-off.sqlite3",
        data_root=tmp_path / "data-off",
        hosted_accounts=HostedAccountsConfig(mailer=RecordingMailer(), cookie_secure=True),
    )
    with TestClient(app, base_url="https://testserver") as client:
        assert client.get("/api/auth/me").json()["self_signup"] is False
