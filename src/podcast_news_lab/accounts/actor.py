"""Who the current request or background job acts for (ADR 0001).

Stores read the actor to scope personal rows. The local personal mode is the implicit
owner (user 1) with the historical single-user semantics; hosted requests are set by
``RequireSession`` and carried into background work with ``submit_in_context``.
"""

from __future__ import annotations

import contextvars
import os
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

ACTOR_USER_ENV = "PNLAB_ACTOR_USER_ID"
ACTOR_HOSTED_ENV = "PNLAB_ACTOR_HOSTED"


@dataclass(frozen=True)
class Actor:
    user_id: int | None
    # Hosted users only see what they explicitly added; local keeps "everything is mine".
    hosted: bool = False
    # Hosted visitor without a session (ADR 0001 游客预览): reads only the public
    # projection; personal stores must never resolve a member id for this actor.
    guest: bool = False

    @property
    def library_default(self) -> int:
        return 0 if self.hosted else 1


LOCAL_OWNER = Actor(user_id=1, hosted=False)
GUEST = Actor(user_id=None, hosted=True, guest=True)
_current: contextvars.ContextVar[Actor | None] = contextvars.ContextVar("pnlab_actor", default=None)


class GuestIdentityError(Exception):
    """A personal-store path was reached without a member identity.

    Raised instead of silently querying as user 0: the guest read surface uses its
    own no-viewer queries, so this error means a route or allowlist bug.
    """


def current_actor() -> Actor:
    return _current.get() or LOCAL_OWNER


def current_user_id() -> int:
    actor = current_actor()
    if actor.guest or actor.user_id is None:
        raise GuestIdentityError("guest requests carry no member identity")
    return actor.user_id


@contextmanager
def acting_as(actor: Actor) -> Iterator[Actor]:
    token = _current.set(actor)
    try:
        yield actor
    finally:
        _current.reset(token)


def set_actor(actor: Actor) -> contextvars.Token:
    return _current.set(actor)


def reset_actor(token: contextvars.Token) -> None:
    _current.reset(token)


def submit_in_context(submit: Callable[..., Any]) -> Callable[..., Any]:
    """Wrap ``executor.submit(fn, *args)`` so background work keeps the requesting actor."""

    def wrapped(fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Any:
        return submit(contextvars.copy_context().run, fn, *args, **kwargs)

    return wrapped


def submit_task_in_context(submit: Callable[[Callable[[], Any]], Any]) -> Callable[..., Any]:
    """Same for submitters that accept one zero-argument task (``submit(task)``)."""

    def wrapped(task: Callable[[], Any]) -> Any:
        context = contextvars.copy_context()
        return submit(lambda: context.run(task))

    return wrapped


def actor_environment() -> dict[str, str]:
    actor = current_actor()
    return {ACTOR_USER_ENV: str(actor.user_id), ACTOR_HOSTED_ENV: "1" if actor.hosted else "0"}


def actor_from_environment(env: Mapping[str, str] | None = None) -> Actor:
    env = os.environ if env is None else env
    value = env.get(ACTOR_USER_ENV, "").strip()
    if not value:
        return LOCAL_OWNER
    return Actor(user_id=int(value), hosted=env.get(ACTOR_HOSTED_ENV) == "1")


def without_owner(row: Any) -> dict[str, Any]:
    """Row dict without ``user_id``: ownership is implied by the session, keeping API shapes."""

    return {key: value for key, value in dict(row).items() if key != "user_id"}
