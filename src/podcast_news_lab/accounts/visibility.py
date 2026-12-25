"""Private-episode visibility shared by every store that lists or opens episodes (ADR 0001).

An episode with rows in ``episode_private_access`` is private to those users; everything
else is shared catalog content. The local owner holds every grant, so local mode sees all.
"""

from __future__ import annotations

from typing import Any


def visible_episode_sql(episode_column: str, user_id: int) -> str:
    """SQL predicate; the user id is an int from the session, never request input."""

    uid = int(user_id)
    return (
        f"(NOT EXISTS (SELECT 1 FROM episode_private_access private_access "
        f"WHERE private_access.episode_id={episode_column}) "
        f"OR EXISTS (SELECT 1 FROM episode_private_access own_access "
        f"WHERE own_access.episode_id={episode_column} AND own_access.user_id={uid}))"
    )


def episode_visible(connection: Any, episode_id: int, user_id: int) -> bool:
    row = connection.execute(
        f"SELECT {visible_episode_sql('?', user_id)}",  # noqa: S608 - int-only fragment
        (episode_id, episode_id),
    ).fetchone()
    return bool(row[0])


def public_episode_sql(episode_column: str) -> str:
    """Predicate for viewers with no account (guests): only never-private episodes.

    Guests hold no ``episode_private_access`` grants, so the "own access" clause of
    ``visible_episode_sql`` can never match; the public read surface uses this form
    so a future guest grant bug cannot leak private rows.
    """

    return (
        f"(NOT EXISTS (SELECT 1 FROM episode_private_access private_access "
        f"WHERE private_access.episode_id={episode_column}))"
    )


def episode_public(connection: Any, episode_id: int) -> bool:
    row = connection.execute(
        f"SELECT {public_episode_sql('?')}",  # noqa: S608 - int-only fragment
        (episode_id,),
    ).fetchone()
    return bool(row[0])


def grant_private(connection: Any, episode_id: int, user_id: int, timestamp: str) -> None:
    connection.execute(
        """INSERT OR IGNORE INTO episode_private_access(user_id, episode_id, created_at)
        VALUES (?, ?, ?)""",
        (user_id, episode_id, timestamp),
    )


def make_public(connection: Any, episode_id: int) -> None:
    connection.execute("DELETE FROM episode_private_access WHERE episode_id=?", (episode_id,))
