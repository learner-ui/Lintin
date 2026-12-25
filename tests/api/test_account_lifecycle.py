from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountStore
from podcast_news_lab.accounts.erasure_service import AccountErasureService
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition import accounts as composition
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database

PASSWORD = "Example-Secret9"
NEW_PASSWORD = "Another-Secret8"


@dataclass
class Clock:
    now: datetime = datetime(2026, 11, 5, 3, tzinfo=UTC)

    def __call__(self):
        return self.now

    def advance(self):
        self.now += timedelta(seconds=61)


class Mailer:
    def __init__(self):
        self.sent = []

    def send_login_code(self, email, code, *, minutes):
        self.sent.append((email, code, "login"))

    def send_account_code(self, email, code, *, minutes, purpose):
        self.sent.append((email, code, purpose))

    def code(self, email):
        return next(code for address, code, _ in reversed(self.sent) if address == email)


@pytest.fixture
def site(tmp_path, monkeypatch):
    clock = Clock()
    mail = Mailer()
    database = Database(tmp_path / "accounts.sqlite3")
    database.migrate()
    store = AccountStore(database)
    store.upsert_invite("owner@example.test", "admin", clock().isoformat())
    original = composition.AccountService
    monkeypatch.setattr(
        composition, "AccountService", lambda *args, **kw: original(*args, **kw, clock=clock)
    )
    app = create_app(
        database_path=database.path,
        data_root=tmp_path / "data",
        hosted_accounts=HostedAccountsConfig(mailer=mail, cookie_secure=False, self_signup=True),
    )
    with TestClient(app) as client:
        yield client, database, mail, clock, tmp_path / "data"


def signup(site, email="alice@example.test", password=PASSWORD):
    client, database, mail, _clock, _root = site
    response = client.post("/api/auth/password/signup", json={"email": email, "password": password})
    assert response.status_code == 202
    assert AccountStore(database).user_by_email(email) is None
    verified = client.post("/api/auth/verify", json={"email": email, "code": mail.code(email)})
    assert verified.status_code == 200
    return verified.json()["user"]["id"]


def test_password_signup_verifies_email_and_grants_200_once(site):
    client, database, mail, _clock, _root = site
    user_id = signup(site)
    assert client.get("/api/user/credits").json()["credits"]["balance"] == 200
    profile = client.get("/api/account")
    assert profile.json()["has_password"] is True
    assert PASSWORD not in profile.text and "scrypt$" not in profile.text
    with database.connect() as connection:
        stored = connection.execute(
            "SELECT password_hash FROM users WHERE id=?", (user_id,)
        ).fetchone()[0]
        assert stored.startswith("scrypt$1$") and PASSWORD not in stored
        assert (
            connection.execute(
                "SELECT COUNT(*) FROM credit_transactions WHERE user_id=? AND amount=200",
                (user_id,),
            ).fetchone()[0]
            == 1
        )
    assert (
        client.post(
            "/api/auth/verify",
            json={"email": "alice@example.test", "code": mail.code("alice@example.test")},
        ).status_code
        == 400
    )
    assert client.post("/api/auth/logout").status_code == 200
    assert client.get("/api/auth/me").status_code == 401
    assert (
        client.post(
            "/api/auth/password/login",
            json={"email": "alice@example.test", "password": "Wrong-Secret9"},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/auth/password/login", json={"email": "alice@example.test", "password": PASSWORD}
        ).status_code
        == 200
    )
    assert client.get("/api/user/credits").json()["credits"]["balance"] == 200


def test_reset_is_purpose_bound_and_revokes_old_sessions(site):
    client, _database, mail, clock, _root = site
    signup(site)
    token = client.cookies.get("lintin_session")
    clock.advance()
    assert (
        client.post(
            "/api/auth/password/request-reset", json={"email": "alice@example.test"}
        ).status_code
        == 202
    )
    code = mail.code("alice@example.test")
    assert mail.sent[-1][2] == "password_reset"
    assert (
        client.post(
            "/api/auth/verify", json={"email": "alice@example.test", "code": code}
        ).status_code
        == 400
    )
    assert (
        client.post(
            "/api/auth/password/reset",
            json={"email": "alice@example.test", "code": code, "password": NEW_PASSWORD},
        ).status_code
        == 200
    )
    assert (
        client.get("/api/auth/me", headers={"Cookie": f"lintin_session={token}"}).status_code == 401
    )
    assert (
        client.post(
            "/api/auth/password/login", json={"email": "alice@example.test", "password": PASSWORD}
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/auth/password/login",
            json={"email": "alice@example.test", "password": NEW_PASSWORD},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/auth/password/reset",
            json={"email": "alice@example.test", "code": code, "password": PASSWORD},
        ).status_code
        == 400
    )


def test_password_rate_limit_and_validation_never_echo_credentials(site):
    client, _database, mail, _clock, _root = site
    assert (
        client.post(
            "/api/auth/password/signup", json={"email": "weak@example.test", "password": "weak"}
        ).status_code
        == 400
    )
    response = client.post(
        "/api/auth/password/login", json={"email": 123, "password": {"secret": PASSWORD}}
    )
    assert response.status_code == 422 and PASSWORD not in response.text
    for _ in range(10):
        assert (
            client.post(
                "/api/auth/password/login",
                json={"email": "unknown@example.test", "password": PASSWORD},
            ).status_code
            == 401
        )
    assert (
        client.post(
            "/api/auth/password/login", json={"email": "unknown@example.test", "password": PASSWORD}
        ).status_code
        == 429
    )
    assert not mail.sent


def seed_content(database, root: Path, alice: int, bob: int, *, outside=False):
    paths = {}
    for name in ["public", "private", "shared", "question", "bob"]:
        path = root / "transcripts" / f"{name}.txt"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(name)
        paths[name] = path
    if outside:
        paths["private"] = root.parent / "outside.txt"
        paths["private"].write_text("must survive")
    with database.transaction() as c:
        c.execute(
            "INSERT INTO podcasts(id,feed_url,title,resolved_at,raw_lookup_json) "
            "VALUES(1,'https://example.test/feed','Test podcast','2026-11-05','{}')"
        )
        for id in [10, 11, 12]:
            c.execute(
                "INSERT INTO episodes(id,podcast_id,guid,episode_key,title,published_at,"
                "description,enclosure_url,enclosure_type,rss_item_hash,created_at,updated_at) "
                "VALUES(?,1,?,?,?,'2026-11-05','description','https://example.test/audio.mp3',"
                "'audio/mpeg','hash','2026-11-05','2026-11-05')",
                (id, str(id), str(id), f"Episode {id}"),
            )
        for id, user in [(11, alice), (12, alice), (12, bob)]:
            c.execute(
                "INSERT INTO episode_private_access(episode_id,user_id,created_at) "
                "VALUES(?,?,'2026-11-05')",
                (id, user),
            )
        c.execute(
            "INSERT INTO artifacts(episode_id,kind,path,status,created_at) "
            "VALUES(11,'transcript_corrected',?,'succeeded','2026-11-05')",
            (str(paths["private"]),),
        )
        for key, episode, task, question, user in [
            ("public", 10, "knowledge", None, alice),
            ("shared", 12, "knowledge", None, alice),
            ("question", 10, "ask", "private question", alice),
            ("bob", 10, "ask", "other question", bob),
        ]:
            c.execute(
                "INSERT INTO ai_runs(id,task,episode_id,question,input_sha256,provider_name,"
                "base_url,api_mode,model,reasoning_effort,prompt_version,status,started_at,"
                "output_path,user_id) VALUES(?,?,?,?, 'hash','test','https://example.test',"
                "'chat_completions','model','default','v1','SUCCEEDED','2026-11-05',?,?)",
                (key, task, episode, question, str(paths[key]), user),
            )
        for user in [alice, bob]:
            c.execute(
                "INSERT INTO user_episode_state(user_id,episode_id,updated_at) "
                "VALUES(?,10,'2026-11-05')",
                (user,),
            )
    return paths


def test_erasure_clears_identity_private_data_and_preserves_other_owners(site):
    client, database, mail, clock, root = site
    alice = signup(site)
    clock.advance()
    with TestClient(client.app) as bob_client:
        bob = signup((bob_client, database, mail, clock, root), "bob@example.test")
    paths = seed_content(database, root, alice, bob)
    clock.advance()
    assert client.post("/api/account/delete-code").status_code == 202
    code = mail.code("alice@example.test")
    assert client.delete("/api/account").status_code == 422
    result = client.request("DELETE", "/api/account", json={"code": code})
    assert result.status_code == 200 and result.json()["cleanup_pending"] is False
    assert client.get("/api/auth/me").status_code == 401
    assert AccountStore(database).user_by_email("alice@example.test") is None
    assert not paths["private"].exists() and not paths["question"].exists()
    assert paths["public"].exists() and paths["shared"].exists() and paths["bob"].exists()
    with database.connect() as c:
        assert c.execute("SELECT id FROM episodes ORDER BY id").fetchall()[0][0] == 10
        assert c.execute("SELECT 1 FROM episodes WHERE id=11").fetchone() is None
        assert [
            r[0]
            for r in c.execute("SELECT user_id FROM episode_private_access WHERE episode_id=12")
        ] == [bob]
        assert c.execute("SELECT user_id FROM ai_runs WHERE id='public'").fetchone()[0] == 1
        assert c.execute("SELECT user_id FROM ai_runs WHERE id='shared'").fetchone()[0] == bob
        assert (
            c.execute("SELECT COUNT(*) FROM user_episode_state WHERE user_id=?", (bob,)).fetchone()[
                0
            ]
            == 1
        )
        assert not c.execute("PRAGMA foreign_key_check").fetchall()
    clock.advance()
    signup(site)
    assert client.get("/api/user/credits").json()["credits"]["balance"] == 0


def test_erasure_refuses_escaped_file_and_leaves_account_intact(site):
    client, database, mail, clock, root = site
    alice = signup(site)
    bob = AccountStore(database).upsert_invite("bob@example.test", "member", clock().isoformat()).id
    paths = seed_content(database, root, alice, bob, outside=True)
    clock.advance()
    client.post("/api/account/delete-code")
    assert (
        client.request(
            "DELETE", "/api/account", json={"code": mail.code("alice@example.test")}
        ).status_code
        == 409
    )
    assert AccountStore(database).user_by_id(alice) is not None
    assert paths["private"].read_text() == "must survive"


def test_erasure_protects_owner_and_running_work(site):
    client, database, mail, clock, _root = site
    client.post("/api/auth/request-code", json={"email": "owner@example.test"})
    client.post(
        "/api/auth/verify",
        json={"email": "owner@example.test", "code": mail.code("owner@example.test")},
    )
    count = len(mail.sent)
    assert client.get("/api/account").json()["can_delete"] is False
    assert client.post("/api/account/delete-code").status_code == 409
    assert len(mail.sent) == count
    alice = signup(site)
    clock.advance()
    client.post("/api/account/delete-code")
    with database.transaction() as c:
        c.execute(
            "INSERT INTO processing_jobs(id,kind,status,command_json,created_at,user_id) "
            "VALUES('running','TEST','RUNNING','[]','2026-11-05',?)",
            (alice,),
        )
    assert (
        client.request(
            "DELETE", "/api/account", json={"code": mail.code("alice@example.test")}
        ).status_code
        == 409
    )
    assert AccountStore(database).user_by_id(alice) is not None


def test_cleanup_never_removes_a_file_replaced_after_erasure(site, monkeypatch):
    client, database, mail, clock, root = site
    alice = signup(site)
    bob = AccountStore(database).upsert_invite("bob@example.test", "member", clock().isoformat()).id
    paths = seed_content(database, root, alice, bob)
    original = AccountErasureService.cleanup_pending
    captured = []
    monkeypatch.setattr(
        AccountErasureService, "cleanup_pending", lambda self: captured.append(self)
    )
    clock.advance()
    client.post("/api/account/delete-code")
    response = client.request(
        "DELETE", "/api/account", json={"code": mail.code("alice@example.test")}
    )
    assert response.status_code == 200 and response.json()["cleanup_pending"]
    paths["private"].write_text("replacement owned by a new upload")
    original(captured[0])
    assert paths["private"].read_text() == "replacement owned by a new upload"
    assert not captured[0].store.pending_for(alice)


def test_erasure_waits_for_admin_processing_exclusively_private_content(site):
    client, database, mail, clock, root = site
    alice = signup(site)
    bob = AccountStore(database).upsert_invite("bob@example.test", "admin", clock().isoformat()).id
    paths = seed_content(database, root, alice, bob)
    clock.advance()
    client.post("/api/account/delete-code")
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO processing_jobs"
            "(id,episode_id,kind,status,command_json,created_at,user_id) "
            "VALUES('admin-work',11,'TEST','RUNNING','[]','2026-11-05',?)",
            (bob,),
        )
    result = client.request(
        "DELETE", "/api/account", json={"code": mail.code("alice@example.test")}
    )
    assert result.status_code == 409
    assert AccountStore(database).user_by_id(alice) is not None
    assert paths["private"].exists()


def test_cleanup_preserves_new_relative_reference_to_the_same_file(site, monkeypatch):
    client, database, mail, clock, root = site
    alice = signup(site)
    bob = AccountStore(database).upsert_invite("bob@example.test", "member", clock().isoformat()).id
    paths = seed_content(database, root, alice, bob)
    original = AccountErasureService.cleanup_pending
    captured = []
    monkeypatch.setattr(
        AccountErasureService, "cleanup_pending", lambda self: captured.append(self)
    )
    clock.advance()
    client.post("/api/account/delete-code")
    result = client.request(
        "DELETE", "/api/account", json={"code": mail.code("alice@example.test")}
    )
    assert result.status_code == 200 and result.json()["cleanup_pending"]
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO artifacts(episode_id,kind,path,status,created_at) "
            "VALUES(10,'transcript_corrected',?,'succeeded','2026-11-05')",
            (str(paths["private"].relative_to(root)),),
        )
    original(captured[0])
    assert paths["private"].read_text() == "private"
    assert not captured[0].store.pending_for(alice)
