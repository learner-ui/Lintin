import sqlite3

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore, load_or_create_secret
from podcast_news_lab.api.app import PROJECT_ROOT
from podcast_news_lab.api.server import create_server_app
from podcast_news_lab.db import Database


def _sign_in(client, root, database_name="podcast-news-lab.sqlite3", role="admin"):
    accounts = AccountService(
        AccountStore(Database(root / database_name)),
        secret=load_or_create_secret(root / "secrets" / "auth-key"),
        mailer=None,
    )
    accounts.invite("owner@example.com", role=role)
    code = accounts.issue_code("owner@example.com")
    response = client.post("/api/auth/verify", json={"email": "owner@example.com", "code": code})
    assert response.status_code == 200, response.text


def test_full_server_settings_and_list_writes_survive_restart(tmp_path):
    env = {"PNLAB_DATA_ROOT": str(tmp_path / "server"), "PNLAB_COOKIE_SECURE": "0"}
    with TestClient(create_server_app(env)) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/ai/providers").status_code == 401
        _sign_in(client, tmp_path / "server")
        session = dict(client.cookies)
        assert client.get("/api/ai/providers").status_code == 200
        assert client.get("/api/asr/providers").status_code == 200
        response = client.post("/api/lists", json={"name": "Saved on server"})
        assert response.status_code == 200, response.text
        list_id = response.json()["id"]
        invalid = client.post("/api/lists", json={"name": ""})
        assert invalid.status_code in {400, 422}
    with TestClient(create_server_app(env)) as client:
        assert client.get(f"/api/lists/{list_id}").status_code == 401
        client.cookies.update(session)  # sessions survive a service restart
        response = client.get(f"/api/lists/{list_id}")
        assert response.status_code == 200
        assert response.json()["name"] == "Saved on server"
    with sqlite3.connect(tmp_path / "server/podcast-news-lab.sqlite3") as database:
        assert database.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 0


@pytest.mark.parametrize(
    "updates",
    [
        {"PNLAB_DATA_ROOT": ""},
        {"PNLAB_DATA_ROOT": "relative"},
        {"PNLAB_DATA_ROOT": "/"},
        {"PNLAB_DATA_ROOT": str(PROJECT_ROOT / "data")},
        {"PNLAB_DATABASE_PATH": "relative.sqlite3"},
        {"PNLAB_DATABASE_PATH": "/tmp/outside.sqlite3"},
        {"PNLAB_BETA_READ_ONLY": "1"},
        {"NEXT_PUBLIC_PNLAB_BETA_READ_ONLY": "1"},
    ],
)
def test_server_rejects_unsafe_or_mismatched_storage_before_creation(tmp_path, updates):
    root = tmp_path / "server"
    with pytest.raises(ValueError):
        create_server_app({"PNLAB_DATA_ROOT": str(root), **updates})
    assert not root.exists()


def test_server_rejects_symlinks_into_source_or_outside_data(tmp_path):
    root = tmp_path / "server"
    root.symlink_to(PROJECT_ROOT / "data")
    with pytest.raises(ValueError):
        create_server_app({"PNLAB_DATA_ROOT": str(root)})
    root.unlink()
    root.mkdir()
    (root / "db.sqlite3").symlink_to(tmp_path / "outside.sqlite3")
    with pytest.raises(ValueError):
        create_server_app(
            {"PNLAB_DATA_ROOT": str(root), "PNLAB_DATABASE_PATH": str(root / "db.sqlite3")}
        )


def test_server_can_reuse_existing_deployment_database(tmp_path):
    root = tmp_path / "server"
    with TestClient(
        create_server_app(
            {
                "PNLAB_DATA_ROOT": str(root),
                "PNLAB_DATABASE_PATH": str(root / "beta.sqlite3"),
                "PNLAB_COOKIE_SECURE": "0",
            }
        )
    ) as client:
        _sign_in(client, root, "beta.sqlite3")
        assert client.get("/api/episodes").status_code == 200
    assert (root / "beta.sqlite3").is_file()
    assert not (root / "podcast-news-lab.sqlite3").exists()


def test_server_reads_smtp_password_from_systemd_credentials(tmp_path):
    credentials = tmp_path / "credentials"
    credentials.mkdir()
    (credentials / "smtp-password").write_text("synthetic-smtp-secret\n")
    env = {
        "PNLAB_DATA_ROOT": str(tmp_path / "server"),
        "PNLAB_SMTP_HOST": "smtp.example.com",
        "PNLAB_SMTP_USERNAME": "noreply@example.com",
        "CREDENTIALS_DIRECTORY": str(credentials),
    }
    from podcast_news_lab.accounts import smtp_mailer_from_env

    mailer = smtp_mailer_from_env(env)
    assert mailer.port == 465 and mailer.sender == "noreply@example.com"
    assert "synthetic-smtp-secret" not in repr(mailer)
    # Missing or empty credential: the service starts, it just cannot mail codes.
    assert smtp_mailer_from_env({**env, "CREDENTIALS_DIRECTORY": ""}) is None
    (credentials / "smtp-password").write_text("\n")
    assert smtp_mailer_from_env(env) is None
    with pytest.raises(ValueError):
        smtp_mailer_from_env({**env, "PNLAB_SMTP_USERNAME": ""})
    assert smtp_mailer_from_env({}) is None
