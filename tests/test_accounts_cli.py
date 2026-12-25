from typer.testing import CliRunner

from podcast_news_lab.accounts import AccountService, AccountStore, load_or_create_secret
from podcast_news_lab.cli import app
from podcast_news_lab.db import Database


def test_admin_cli_invites_issues_a_working_code_and_disables(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PNLAB_STORAGE_ROOT", str(tmp_path / "data"))
    monkeypatch.setenv("PNLAB_DATABASE", str(tmp_path / "data" / "server.sqlite3"))
    runner = CliRunner()

    invited = runner.invoke(app, ["accounts", "invite", "Owner@Example.com", "--admin"])
    assert invited.exit_code == 0, invited.output
    assert "owner@example.com admin invited" in invited.output
    issued = runner.invoke(app, ["accounts", "issue-code", "owner@example.com"])
    assert issued.exit_code == 0, issued.output
    code = issued.output.strip().splitlines()[-1]

    # The server process shares the key file, so the printed code logs in there.
    accounts = AccountService(
        AccountStore(Database(tmp_path / "data" / "server.sqlite3")),
        secret=load_or_create_secret(tmp_path / "data" / "secrets" / "auth-key"),
        mailer=None,
    )
    token, user = accounts.verify_code("owner@example.com", code)
    assert user.role == "admin"

    assert runner.invoke(app, ["accounts", "disable", "owner@example.com"]).exit_code == 0
    assert accounts.session_user(token) is None
    assert runner.invoke(app, ["accounts", "issue-code", "owner@example.com"]).exit_code == 1
    assert runner.invoke(app, ["accounts", "issue-code", "stranger@example.com"]).exit_code == 1
    listed = runner.invoke(app, ["accounts", "list"])
    assert "owner@example.com\tadmin\tdisabled" in listed.output
