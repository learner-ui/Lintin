"""Hosted-mode accounts: invite-only email-code login and sessions (ADR 0001).

Exports load lazily: ``accounts.actor`` is imported by low-level stores (including
``db.py``), so importing the package must not pull in the store or FastAPI layers.
"""

from importlib import import_module
from typing import Any

_EXPORTS = {
    "PUBLIC_PATHS": "api",
    "SESSION_COOKIE": "api",
    "RequireSession": "api",
    "create_accounts_router": "api",
    "Mailer": "mailer",
    "SmtpMailer": "mailer",
    "smtp_mailer_from_env": "mailer",
    "AccountService": "service",
    "load_or_create_secret": "service",
    "AccountStore": "store",
    "User": "store",
}

__all__ = sorted(_EXPORTS)


def __getattr__(name: str) -> Any:
    if name not in _EXPORTS:
        raise AttributeError(name)
    return getattr(import_module(f"podcast_news_lab.accounts.{_EXPORTS[name]}"), name)
