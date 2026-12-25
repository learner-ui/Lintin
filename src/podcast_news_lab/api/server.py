"""Hosted application composition: independent storage and required login (ADR 0001)."""

from __future__ import annotations

import os
from collections.abc import Mapping
from pathlib import Path

from fastapi import FastAPI

from podcast_news_lab.accounts import smtp_mailer_from_env
from podcast_news_lab.api.app import PROJECT_ROOT, create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.asr.pool_monitor import ASRPoolMonitor, credential_loader


def create_server_app(environ: Mapping[str, str] | None = None) -> FastAPI:
    env = os.environ if environ is None else environ
    if any(
        env.get(name) == "1"
        for name in ("PNLAB_BETA_READ_ONLY", "NEXT_PUBLIC_PNLAB_BETA_READ_ONLY")
    ):
        raise ValueError("The full server cannot use a read-only deployment configuration")
    value = env.get("PNLAB_DATA_ROOT", "")
    root = Path(value)
    if not value or not root.is_absolute():
        raise ValueError("PNLAB_DATA_ROOT must be an explicit absolute path")
    root = root.resolve()
    if root == Path(root.anchor) or root == PROJECT_ROOT or root.is_relative_to(PROJECT_ROOT):
        raise ValueError("Server data must be outside the source checkout")
    database = Path(env.get("PNLAB_DATABASE_PATH", str(root / "podcast-news-lab.sqlite3")))
    if not database.is_absolute():
        raise ValueError("PNLAB_DATABASE_PATH must be an absolute path")
    database = database.resolve()
    if database == root or not database.is_relative_to(root):
        raise ValueError("Server database must be within PNLAB_DATA_ROOT")
    hosted = HostedAccountsConfig(
        mailer=smtp_mailer_from_env(env),
        # Plain HTTP is only acceptable through the loopback SSH tunnel before HTTPS exists.
        cookie_secure=env.get("PNLAB_COOKIE_SECURE", "1") != "0",
        upload_retention_days=int(env.get("PNLAB_UPLOAD_RETENTION_DAYS", "90")),
        # Guest preview / self signup (ADR 0001 游客预览): off unless the deployment
        # sets PNLAB_SELF_SIGNUP=1. Budgets bound site-wide signup mails and new
        # grant-carrying accounts per day; existing users can always log in.
        self_signup=env.get("PNLAB_SELF_SIGNUP") == "1",
        signup_initial_credits=int(env.get("PNLAB_SIGNUP_INITIAL_CREDITS", "200")),
        signup_daily_code_cap=int(env.get("PNLAB_SIGNUP_DAILY_CODE_CAP", "100")),
        signup_daily_account_cap=int(env.get("PNLAB_SIGNUP_DAILY_ACCOUNT_CAP", "50")),
    )
    return create_app(
        database_path=database,
        data_root=root,
        hosted_accounts=hosted,
        asr_pool_monitor=ASRPoolMonitor(credential_loader(env.get("CREDENTIALS_DIRECTORY"))),
    )
