"""Credential, profile and rate-limit transactions for one hosted identity."""

from __future__ import annotations

from podcast_news_lab.accounts.store import CodeRateLimited
from podcast_news_lab.db import Database


class CredentialStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def password_hash(self, user_id: int) -> str | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT password_hash FROM users WHERE id=?", (user_id,)
            ).fetchone()
        return row[0] if row else None

    def reserve_attempt(self, identity: str, requester: str | None, now: str, since: str) -> None:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            identity_count = connection.execute(
                "SELECT COUNT(*) FROM auth_password_attempts "
                "WHERE identity_hash=? AND created_at>=?",
                (identity, since),
            ).fetchone()[0]
            requester_count = (
                connection.execute(
                    "SELECT COUNT(*) FROM auth_password_attempts "
                    "WHERE requester_hash=? AND created_at>=?",
                    (requester, since),
                ).fetchone()[0]
                if requester
                else 0
            )
            total = connection.execute(
                "SELECT COUNT(*) FROM auth_password_attempts WHERE created_at>=?", (since,)
            ).fetchone()[0]
            if identity_count >= 10 or requester_count >= 40 or total >= 200:
                raise CodeRateLimited
            connection.execute("DELETE FROM auth_password_attempts WHERE created_at<?", (since,))
            connection.execute(
                "INSERT INTO auth_password_attempts(identity_hash,requester_hash,created_at) "
                "VALUES(?,?,?)",
                (identity, requester, now),
            )

    def open_session(
        self, user_id: int, expected_hash: str, token_hash: str, now: str, expires: str
    ) -> bool:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            valid = connection.execute(
                "SELECT 1 FROM users WHERE id=? AND status='active' AND password_hash=?",
                (user_id, expected_hash),
            ).fetchone()
            if not valid:
                return False
            connection.execute(
                "INSERT INTO auth_sessions(token_hash,user_id,created_at,expires_at,last_seen_at) "
                "VALUES(?,?,?,?,?)",
                (token_hash, user_id, now, expires, now),
            )
            connection.execute("UPDATE users SET last_login_at=? WHERE id=?", (now, user_id))
        return True

    def set_password(self, user_id: int, code_id: int, encoded: str, now: str) -> bool:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            user = connection.execute("SELECT status FROM users WHERE id=?", (user_id,)).fetchone()
            if user is None or user[0] == "disabled":
                return False
            used = connection.execute(
                "UPDATE auth_login_codes SET consumed_at=? WHERE id=? AND purpose='password_reset' "
                "AND consumed_at IS NULL AND expires_at>? AND attempts<5",
                (now, code_id, now),
            ).rowcount
            if used != 1:
                return False
            connection.execute(
                "UPDATE users SET password_hash=?,status='active' WHERE id=?", (encoded, user_id)
            )
            connection.execute("DELETE FROM auth_sessions WHERE user_id=?", (user_id,))
        return True

    def profile(self, user_id: int) -> dict | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT id,email,role,status,display_name,"
                "password_hash IS NOT NULL AS has_password "
                "FROM users WHERE id=? AND status='active'",
                (user_id,),
            ).fetchone()
            admins = connection.execute(
                "SELECT COUNT(*) FROM users WHERE role='admin' AND status='active'"
            ).fetchone()[0]
        if row is None:
            return None
        result = dict(row)
        result["has_password"] = bool(result["has_password"])
        result["can_delete"] = user_id != 1 and (result["role"] != "admin" or admins > 1)
        return result

    def update_name(self, user_id: int, name: str | None) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE users SET display_name=? WHERE id=? AND status='active'", (name, user_id)
            )
