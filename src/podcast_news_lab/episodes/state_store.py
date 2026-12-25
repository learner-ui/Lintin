"""Transactional, account-owned episode state and playback checkpoints."""

from __future__ import annotations

from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id, without_owner
from podcast_news_lab.accounts.readability import episode_readable
from podcast_news_lab.accounts.visibility import visible_episode_sql
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.library.list_identity_store import ListIdentityStore


class PlaybackConflict(ValueError):
    def __init__(self, state: dict[str, Any]):
        self.state = state
        super().__init__("Playback changed in another session; resume to use its latest position")


class EpisodeStateStore:
    def __init__(self, database: Database):
        self.database = database

    @staticmethod
    def _account_scope(connection: Any) -> str:
        if not current_actor().hosted:
            return "local"
        user = connection.execute(
            "SELECT created_at FROM users WHERE id=?", (current_user_id(),)
        ).fetchone()
        return f"{current_user_id()}:{user[0]}"

    def _check_account(self, connection: Any, expected: str | None) -> None:
        if expected is not None and expected != self._account_scope(connection):
            raise PlaybackConflict({})

    @staticmethod
    def _read(connection: Any, episode_id: int) -> dict[str, Any]:
        uid = current_user_id()
        row = connection.execute(
            "SELECT * FROM user_episode_state WHERE user_id=? AND episode_id=?",
            (uid, episode_id),
        ).fetchone()
        if row:
            return without_owner(row)
        return dict(
            episode_id=episode_id,
            starred=0,
            completed=0,
            is_read=0,
            in_library=current_actor().library_default,
            queued=0,
            in_inbox=0,
            queue_position=None,
            list_name=None,
            play_position_seconds=0,
            last_played_at=None,
            playback_revision=0,
            playback_updated_at=None,
            playback_finished=0,
            playback_write_id=None,
        )

    @staticmethod
    def _write(connection: Any, state: dict[str, Any]) -> dict[str, Any]:
        values = {**state, "user_id": current_user_id(), "updated_at": now_iso()}
        # Keys come exclusively from _read's schema/defaults and this module.
        columns = ", ".join(values)
        updates = ", ".join(
            f"{key}=excluded.{key}" for key in values if key not in {"user_id", "episode_id"}
        )
        connection.execute(
            f"INSERT INTO user_episode_state({columns}) VALUES "  # noqa: S608
            f"({', '.join('?' for _ in values)}) "
            f"ON CONFLICT(user_id, episode_id) DO UPDATE SET {updates}",
            tuple(values.values()),
        )
        return EpisodeStateStore._read(connection, state["episode_id"])

    @staticmethod
    def _checkpoint(
        state: dict[str, Any], position: float, write_id: str | None, finished: bool = False
    ) -> None:
        state.update(
            play_position_seconds=position,
            playback_revision=state["playback_revision"] + 1,
            playback_updated_at=now_iso(),
            playback_finished=int(finished),
            playback_write_id=write_id,
        )

    @staticmethod
    def _queue(
        connection: Any, state: dict[str, Any], action: str | None, after: int | None = None
    ) -> None:
        if not state["queued"]:
            state["queue_position"] = None
            return
        if action is None and state["queue_position"] is not None:
            return
        uid = current_user_id()
        ids = [
            r[0]
            for r in connection.execute(
                "SELECT episode_id FROM user_episode_state WHERE user_id=? AND queued=1 "
                "AND episode_id<>? ORDER BY queue_position, updated_at, episode_id",
                (uid, state["episode_id"]),
            )
        ]
        index = (ids.index(after) + 1 if after in ids else 0) if action == "next" else len(ids)
        ids.insert(index, state["episode_id"])
        connection.executemany(
            "UPDATE user_episode_state SET queue_position=? WHERE user_id=? AND episode_id=?",
            [(i, uid, eid) for i, eid in enumerate(ids)],
        )
        state["queue_position"] = index

    def get(self, episode_id: int) -> dict[str, Any]:
        with self.database.connect() as connection:
            state = self._read(connection, episode_id)
            state["account_scope"] = self._account_scope(connection)
            state["can_read_content"] = episode_readable(connection, episode_id, current_user_id())
            return state

    def update(self, episode_id: int, **changes: Any) -> dict[str, Any]:
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._check_account(connection, changes.pop("expected_account_scope", None))
            state = self._read(connection, episode_id)
            position = changes.pop("play_position_seconds", None)
            expected = changes.pop("expected_playback_revision", None)
            write_id = changes.pop("playback_write_id", None)
            finished = changes.pop("playback_finished", None)
            if position is not None:
                if write_id and state["playback_write_id"] == write_id:
                    return state
                if expected is not None and expected != state["playback_revision"]:
                    raise PlaybackConflict(state)
                self._checkpoint(state, position, write_id, bool(finished))
            if changes.pop("played", None):
                state["last_played_at"] = now_iso()
            list_name = changes.pop("list_name", None)
            if changes.pop("list_name_provided", False):
                if list_name:
                    ListIdentityStore.require_kind(connection, "episodes", name=list_name)
                state["list_name"] = list_name
            action = changes.pop("queue_action", None)
            after = changes.pop("queue_after_episode_id", None)
            for key, value in changes.items():
                if value is not None:
                    state[key] = int(value) if isinstance(value, bool) else value
            if changes.get("completed") is True or changes.get("in_library") is False:
                state["in_inbox"] = 0
            if (
                changes.get("in_library") is None
                and current_actor().hosted
                and (changes.get("starred") is True or changes.get("queued") is True or list_name)
            ):
                state["in_library"] = 1
            self._queue(connection, state, action, after)
            written = self._write(connection, state)
            if changes.get("in_library") is True or (
                current_actor().hosted and written["in_library"] == 1
            ):
                timestamp = now_iso()
                connection.execute(
                    """
                    INSERT OR IGNORE INTO corpus_episode_memberships(
                        corpus_id, episode_id, discovery_source, processing_policy,
                        processing_status, added_at, last_seen_at
                    )
                    SELECT id, ?, 'user_state', 'on_demand', 'CATALOGED', ?, ?
                    FROM search_corpora
                    WHERE slug='library' AND enabled=1
                    """,
                    (episode_id, timestamp, timestamp),
                )
            return written

    def start(
        self,
        episode_id: int,
        *,
        request_id: str,
        start_seconds: float | None = None,
        expected_account_scope: str | None = None,
    ) -> dict[str, Any]:
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._check_account(connection, expected_account_scope)
            state = self._read(connection, episode_id)
            if state["playback_write_id"] == request_id:
                return state
            position = (
                start_seconds
                if start_seconds is not None
                else (0 if state["playback_finished"] else state["play_position_seconds"])
            )
            self._checkpoint(state, position, request_id)
            state.update(last_played_at=now_iso(), queued=1, in_library=1)
            self._queue(connection, state, "next")
            return self._write(connection, state)

    def advance(
        self,
        episode_id: int,
        *,
        request_id: str,
        expected_playback_revision: int,
        position_seconds: float,
        expected_account_scope: str | None = None,
    ) -> dict[str, Any]:
        uid = current_user_id()
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._check_account(connection, expected_account_scope)
            previous = connection.execute(
                "SELECT * FROM playback_transitions WHERE user_id=? AND request_id=?",
                (uid, request_id),
            ).fetchone()
            latest = connection.execute(
                "SELECT episode_id FROM user_episode_state WHERE user_id=? "
                "AND last_played_at IS NOT NULL ORDER BY last_played_at DESC LIMIT 1",
                (uid,),
            ).fetchone()
            state = self._read(connection, episode_id)
            if previous:
                next_id = previous["next_episode_id"]
                next_state = self._read(connection, next_id) if next_id else None
                if previous["from_episode_id"] != episode_id or (
                    next_state
                    and (
                        next_state["playback_revision"] != previous["next_revision"]
                        or latest[0] != next_id
                    )
                ):
                    raise PlaybackConflict(state)
                return {"next_state": next_state}
            if state["playback_revision"] != expected_playback_revision or (
                latest and latest[0] != episode_id
            ):
                raise PlaybackConflict(state)
            self._checkpoint(state, position_seconds, request_id, True)
            state.update(queued=0, queue_position=None)
            self._write(connection, state)
            next_row = connection.execute(
                "SELECT s.episode_id FROM user_episode_state s WHERE s.user_id=? AND s.queued=1 "
                f"AND {visible_episode_sql('s.episode_id', uid)} "
                "ORDER BY s.queue_position, s.updated_at, s.episode_id LIMIT 1",
                (uid,),
            ).fetchone()
            next_state = self._read(connection, next_row[0]) if next_row else None
            if next_state:
                self._checkpoint(
                    next_state,
                    0 if next_state["playback_finished"] else next_state["play_position_seconds"],
                    request_id,
                )
                next_state["last_played_at"] = now_iso()
                next_state = self._write(connection, next_state)
            connection.execute(
                "INSERT INTO playback_transitions VALUES (?, ?, ?, ?, ?, ?)",
                (
                    uid,
                    request_id,
                    episode_id,
                    next_row[0] if next_row else None,
                    next_state["playback_revision"] if next_state else None,
                    now_iso(),
                ),
            )
            return {"next_state": next_state}
