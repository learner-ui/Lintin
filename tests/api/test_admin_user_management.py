from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore, load_or_create_secret
from podcast_news_lab.accounts.admin_models import AdminUserError
from podcast_news_lab.accounts.admin_query_store import AdminUserQueryStore
from podcast_news_lab.accounts.admin_service import AdminUserService
from podcast_news_lab.accounts.admin_store import AdminUserStore
from podcast_news_lab.accounts.credits_store import CreditsStore
from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database

NOW = datetime(2026, 11, 11, 12, tzinfo=UTC)


@pytest.fixture
def database(tmp_path):
    database = Database(tmp_path / "admin.sqlite3")
    database.migrate()
    with database.transaction() as connection:
        for user_id in range(1, 46):
            connection.execute(
                "INSERT INTO users(id,email,role,status,created_at,last_login_at,signup_source,"
                "display_name,password_hash) VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    user_id,
                    f"u{user_id}@example.test" if user_id != 7 else "literal_100%@example.test",
                    "admin" if user_id in (1, 2) else "member",
                    "disabled" if user_id == 4 else "invited" if user_id == 5 else "active",
                    "2026-11-11T10:00:00+08:00",
                    None if user_id == 5 else NOW.isoformat(),
                    ["legacy", "admin_invite", "self_signup"][user_id % 3],
                    f"测试用户{user_id}",
                    "private-password-hash",
                ),
            )
    return database


def test_all_registration_sources_are_paged_filtered_and_not_initialized_by_reads(database):
    query = AdminUserQueryStore(database)
    result = query.page(1, now=NOW)
    assert result["total"] == 45 and len(result["users"]) == 20
    assert result["summary"] == {
        "total": 45,
        "active": 43,
        "disabled": 1,
        "invited": 1,
        "active_admins": 2,
        "registered_24h": 44,
    }
    ids = [u["id"] for page in (1, 2, 3) for u in query.page(1, page=page)["users"]]
    assert len(ids) == len(set(ids)) == 45
    assert query.page(1, page=99)["page"] == 3
    assert query.page(1, source="self_signup")["total"] == 15
    assert query.page(1, status="disabled")["users"][0]["id"] == 4
    assert query.page(1, q="100%_")["total"] == 0
    assert query.page(1, q="_")["total"] == 1
    assert query.page(1, q="%")["total"] == 1
    assert query.page(1, q="测试用户45")["users"][0]["id"] == 45
    assert query.page(1, q="45")["users"][0]["id"] == 45
    assert "private-password-hash" not in json.dumps(result)
    assert all(u["balance"] == 100 and not u["balance_initialized"] for u in result["users"])
    with database.connect() as connection:
        assert connection.execute("SELECT count(*) FROM user_credits").fetchone()[0] == 0
    assert query.detail(1, 1)["user"]["can_disable"] is False
    assert query.detail(1, 2)["user"]["can_change_role"] is True


def test_usage_uses_real_time_offsets_and_omits_private_ledger_titles(database):
    with database.transaction() as connection:
        for value, timestamp in (
            (-12, "2026-11-10T19:30:00+08:00"),
            (-5, "2026-11-10T21:30:00+08:00"),
        ):
            connection.execute(
                "INSERT INTO credit_transactions(user_id,amount,action_type,title,"
                "balance_after,created_at) "
                "VALUES(3,?,'transcribe_process','PRIVATE EPISODE TITLE',0,?)",
                (value, timestamp),
            )
        connection.execute(
            "INSERT INTO credit_transactions(user_id,amount,action_type,title,"
            "balance_after,created_at) "
            "VALUES(3,-50,'manual_adjustment','ADMIN REASON',0,?)",
            (NOW.isoformat(),),
        )
    query = AdminUserQueryStore(database)
    result = query.page(1, sort="usage", now=NOW)
    assert result["users"][0]["id"] == 3
    assert result["users"][0]["debited_24h"] == 5
    assert "PRIVATE EPISODE TITLE" not in json.dumps(query.detail(1, 3))
    assert "ADMIN REASON" not in json.dumps(query.detail(1, 3))
    assert query.detail(1, 9999) is None


@pytest.fixture
def management(database):
    return AdminUserService(
        AdminUserStore(database, AccountStore(database), CreditsStore(database)),
        AdminUserQueryStore(database),
    )


def command(action, **fields):
    return {
        "request_id": str(uuid4()),
        "action": action,
        "reason": "核对账号使用情况",
        "expected_created_at": "2026-11-11T10:00:00+08:00",
        **fields,
    }


def test_deleted_account_id_reuse_cannot_receive_an_old_management_action(database, management):
    old_action = command("credits", mode="add", amount=50)
    with database.transaction() as conn:
        conn.execute("DELETE FROM users WHERE id=45")
        conn.execute(
            "INSERT INTO users(id,email,role,status,created_at) "
            "VALUES(45,'new@example.test','member','active','2026-11-11T15:00:00+08:00')"
        )
    with pytest.raises(AdminUserError):
        management.perform(1, 45, old_action)
    with database.connect() as conn:
        assert conn.execute("SELECT count(*) FROM user_credits WHERE user_id=45").fetchone()[0] == 0


def test_credit_mutation_is_atomic_idempotent_and_rejects_stale_set(database, management):
    add = command("credits", mode="add", amount=50)
    result = management.perform(1, 3, add)
    assert (result["previous"], result["balance"]) == (100, 150)
    assert management.perform(1, 3, add)["replayed"]
    with pytest.raises(AdminUserError):
        management.perform(1, 3, {**add, "amount": 51})
    with pytest.raises(AdminUserError):
        management.perform(1, 3, command("credits", mode="set", amount=999, expected_balance=100))
    with pytest.raises(AdminUserError):
        management.perform(1, 3, command("credits", mode="deduct", amount=151))
    detail = management.detail(1, 3)
    assert detail["user"]["balance"] == 150
    assert len(detail["audit"]) == 1 and detail["audit"][0]["actor_user_id"] == 1
    assert detail["audit"][0]["before"]["balance"] == 100
    with database.connect() as conn:
        assert (
            conn.execute(
                "SELECT count(*) FROM credit_transactions WHERE reference_id LIKE 'admin:%'"
            ).fetchone()[0]
            == 1
        )


def test_concurrent_usage_and_repeated_admin_clicks_do_not_lose_credits(database, management):
    credits = CreditsStore(database)
    credits.get_or_create(3)
    add = command("credits", mode="add", amount=10)

    def debit():
        credits.deduct(3, amount=1, action_type="ask_question", title="private question")

    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(management.perform, 1, 3, add) for _ in range(8)]
        futures += [pool.submit(debit) for _ in range(8)]
        futures += [pool.submit(credits.checkin, 3) for _ in range(8)]
        for future in futures:
            future.result()
    with database.connect() as conn:
        checkins = conn.execute(
            "SELECT amount FROM credit_transactions WHERE user_id=3 AND action_type='daily_checkin'"
        ).fetchall()
    assert len(checkins) == 1
    assert management.detail(1, 3)["user"]["balance"] == 102 + checkins[0][0]
    assert len(management.detail(1, 3)["audit"]) == 1


def test_audit_failure_rolls_back_balance_and_ledger(database, management):
    with database.transaction() as conn:
        conn.execute(
            "CREATE TRIGGER reject_audit BEFORE INSERT ON admin_user_actions "
            "BEGIN SELECT RAISE(ABORT,'fixture'); END"
        )
    import sqlite3

    with pytest.raises(sqlite3.IntegrityError):
        management.perform(1, 3, command("credits", mode="add", amount=50))
    with database.connect() as conn:
        assert conn.execute("SELECT count(*) FROM user_credits WHERE user_id=3").fetchone()[0] == 0
        assert (
            conn.execute("SELECT count(*) FROM credit_transactions WHERE user_id=3").fetchone()[0]
            == 0
        )


def test_status_role_and_legacy_invite_preserve_identity_and_prevent_self_lockout(
    database, management
):
    for action, fields in (("disable", {}), ("role", {"role": "member"}), ("revoke_sessions", {})):
        with pytest.raises(AdminUserError):
            management.perform(
                1, 1, command(action, expected_status="active", expected_role="admin", **fields)
            )
    with pytest.raises(AdminUserError):
        management.legacy_invite(1, "u1@example.test", "member")
    management.perform(1, 3, command("disable", expected_status="active", expected_role="member"))
    with pytest.raises(AdminUserError):
        management.perform(
            1, 3, command("restore", expected_status="active", expected_role="member")
        )
    restored = management.perform(
        1, 3, command("restore", expected_status="disabled", expected_role="member")
    )
    assert restored["status"] == "active"
    changed = management.perform(
        1, 3, command("role", role="admin", expected_status="active", expected_role="member")
    )
    assert changed["role"] == "admin"
    with database.connect() as conn:
        row = conn.execute("SELECT signup_source,password_hash FROM users WHERE id=3").fetchone()
        assert tuple(row) == ("legacy", "private-password-hash")


def test_mutual_admin_disable_serializes_and_cannot_leave_no_administrator(database, management):
    with database.transaction() as conn:
        conn.execute("UPDATE users SET role='member' WHERE id=1")
        conn.execute("UPDATE users SET role='admin' WHERE id=3")

    def disable(actor, target):
        try:
            return management.perform(
                actor, target, command("disable", expected_status="active", expected_role="admin")
            )
        except AdminUserError as error:
            return error.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda pair: disable(*pair), [(2, 3), (3, 2)]))
    assert sum(isinstance(result, dict) for result in results) == 1
    assert 403 in results
    with database.connect() as conn:
        assert (
            conn.execute(
                "SELECT count(*) FROM users WHERE role='admin' AND status='active'"
            ).fetchone()[0]
            == 1
        )


def test_http_permissions_logout_disable_restore_and_audit(database, tmp_path):
    root = tmp_path / "data"
    app = create_app(
        database_path=database.path,
        data_root=root,
        secret_store=MemorySecretStore(),
        asr_secret_store=MemorySecretStore(),
        hosted_accounts=HostedAccountsConfig(mailer=None, cookie_secure=False),
    )
    # Honor the unchanged resend limit without sleeping or bypassing it.
    code_clock = [datetime.now(UTC) - timedelta(minutes=5)]
    accounts = AccountService(
        AccountStore(database),
        secret=load_or_create_secret(root / "secrets/auth-key"),
        mailer=None,
        clock=lambda: code_clock[0],
    )

    def issue(email):
        code = accounts.issue_code(email)
        code_clock[0] += timedelta(seconds=61)
        return code

    def login(client, email):
        code = issue(email)
        assert (
            client.post("/api/auth/verify", json={"email": email, "code": code}).status_code == 200
        )

    with TestClient(app) as admin, TestClient(app) as member, TestClient(app) as guest:
        login(admin, "u1@example.test")
        login(member, "u3@example.test")
        assert guest.get("/api/admin/users").status_code == 401
        assert member.get("/api/admin/users").status_code == 403
        assert member.get("/api/admin/users/1").status_code == 403
        assert (
            member.post(
                "/api/admin/users/3/actions", json=command("credits", mode="add", amount=5)
            ).status_code
            == 403
        )
        result = admin.get("/api/admin/users?page_size=100")
        assert result.status_code == 200 and len(result.json()["users"]) == 45
        assert "private-password-hash" not in result.text
        assert result.headers["cache-control"] == "no-store"
        pending_code = issue("u3@example.test")
        old_cookie = dict(member.cookies)
        disable = command("disable", expected_status="active", expected_role="member")
        assert admin.post("/api/admin/users/3/actions", json=disable).status_code == 200
        assert member.get("/api/auth/me").status_code == 401
        restore = command("restore", expected_status="disabled", expected_role="member")
        assert admin.post("/api/admin/users/3/actions", json=restore).status_code == 200
        member.cookies.update(old_cookie)
        assert member.get("/api/auth/me").status_code == 401
        assert (
            member.post(
                "/api/auth/verify", json={"email": "u3@example.test", "code": pending_code}
            ).status_code
            == 400
        )
        login(member, "u3@example.test")
        revoke = command("revoke_sessions", expected_status="active", expected_role="member")
        assert admin.post("/api/admin/users/3/actions", json=revoke).status_code == 200
        assert member.get("/api/auth/me").status_code == 401
        detail = admin.get("/api/admin/users/3").json()
        assert len(detail["audit"]) == 3 and detail["user"]["sessions"] == 0
        assert admin.get("/api/admin/users?sort=sql-injection").status_code == 422
