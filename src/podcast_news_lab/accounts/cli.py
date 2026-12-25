"""Server-administrator commands for hosted accounts; run on the server as the service user."""

from __future__ import annotations

from typing import Annotated

import typer

from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.accounts.credits_store import CreditsStore, InsufficientCreditsError
from podcast_news_lab.accounts.service import (
    AccountError,
    AccountService,
    load_or_create_secret,
    normalize_email,
)
from podcast_news_lab.accounts.store import AccountStore

accounts_app = typer.Typer(no_args_is_help=True, help="Hosted-mode accounts (ADR 0001)")


def _service(context: typer.Context) -> AccountService:
    runtime = context.obj
    return AccountService(
        AccountStore(runtime.database),
        secret=load_or_create_secret(runtime.config.storage.root / "secrets" / "auth-key"),
        mailer=None,
    )


def _run(action):
    try:
        return action()
    except AccountError as error:
        typer.echo(error.detail, err=True)
        raise typer.Exit(1) from error


@accounts_app.command("invite")
def invite(
    context: typer.Context,
    email: str,
    admin: Annotated[bool, typer.Option("--admin", help="Grant administrator role")] = False,
) -> None:
    """Allow an email address to log in."""
    user = _run(lambda: _service(context).invite(email, role="admin" if admin else "member"))
    typer.echo(f"{user.email} {user.role} {user.status}")


@accounts_app.command("list")
def list_users(context: typer.Context) -> None:
    for user in _service(context).users():
        typer.echo(
            f"{user.id}\t{user.email}\t{user.role}\t{user.status}\t{user.last_login_at or '-'}"
        )


@accounts_app.command("disable")
def disable(context: typer.Context, email: str) -> None:
    """Block an address and revoke its sessions."""
    if not _run(lambda: _service(context).disable(email)):
        typer.echo("No such user", err=True)
        raise typer.Exit(1)
    typer.echo("disabled")


@accounts_app.command("set-upload-quota")
def set_upload_quota(
    context: typer.Context,
    email: str,
    megabytes: Annotated[int | None, typer.Argument(min=0)] = None,
    default: Annotated[bool, typer.Option("--default", help="Back to the plan default")] = False,
) -> None:
    """Set a user's private upload space in MB (ADR 0002)."""
    if (megabytes is None) == (not default):
        typer.echo("Give MB or --default", err=True)
        raise typer.Exit(2)
    service = _service(context)
    quota = None if default else megabytes * 1024 * 1024
    if not _run(lambda: service.store.set_upload_quota(normalize_email(email), quota)):
        typer.echo("No such user", err=True)
        raise typer.Exit(1)
    typer.echo("default" if quota is None else f"{megabytes} MB")


@accounts_app.command("issue-code")
def issue_code(context: typer.Context, email: str) -> None:
    """Print a one-time login code to this terminal (when mail delivery is not configured)."""
    typer.echo(_run(lambda: _service(context).issue_code(email)))


@accounts_app.command("credits")
def adjust_credits(
    context: typer.Context,
    user: Annotated[str, typer.Argument(help="Email, or the numeric user id")],
    add: Annotated[
        int | None, typer.Option("--add", help="Credits to add (negative removes)")
    ] = None,
    set_to: Annotated[int | None, typer.Option("--set", min=0, help="New balance")] = None,
    reason: Annotated[str, typer.Option("--reason")] = "管理员调整",
) -> None:
    """Grant or set a user's credits; every change is a ledger entry (ADR 0001 §7)."""
    if (add is None) == (set_to is None):
        typer.echo("Give --add or --set", err=True)
        raise typer.Exit(2)
    store = AccountStore(context.obj.database)
    account = (
        store.user_by_id(int(user))
        if user.isdigit()
        else store.user_by_email(normalize_email(user))
    )
    if account is None:
        typer.echo("No such user", err=True)
        raise typer.Exit(1)
    try:
        before, after = CreditsService(CreditsStore(context.obj.database)).adjust(
            account.id, add=add, set_to=set_to, reason=reason
        )
    except InsufficientCreditsError as error:
        typer.echo(str(error), err=True)
        raise typer.Exit(1) from error
    typer.echo(f"{account.email}\t{before} -> {after}")
