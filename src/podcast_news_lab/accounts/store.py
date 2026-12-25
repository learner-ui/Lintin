"""SQL for hosted accounts, login codes and sessions."""

from __future__ import annotations

from dataclasses import dataclass, field

from podcast_news_lab.db import Database


@dataclass(frozen=True)
class User:
    id: int
    email: str
    role: str
    status: str
    created_at: str
    last_login_at: str | None
    display_name: str | None = None


@dataclass(frozen=True)
class LoginCode:
    id: int
    code_hash: str
    attempts: int
    purpose: str = "login"
    password_hash: str | None = field(default=None, repr=False)


class SignupBudgetExhausted(Exception):
    """The site-wide daily signup budget is spent; the code stays valid for later."""


class EmailAlreadyRegistered(Exception):
    """A concurrent registration created the account first; the code was not consumed."""


@dataclass(frozen=True)
class Session:
    user_id: int
    expires_at: str
    last_seen_at: str


_USER_COLUMNS = "id, email, role, status, created_at, last_login_at, display_name"


def _user(row) -> User | None:
    return User(**dict(row)) if row is not None else None


class CodeRateLimited(Exception):
    """Atomic code reservation exceeded a configured limit."""


class AccountStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def user_by_email(self, email: str) -> User | None:
        with self.database.connect() as connection:
            return _user(
                connection.execute(
                    f"SELECT {_USER_COLUMNS} FROM users WHERE email=?", (email,)
                ).fetchone()
            )

    def user_by_id(self, user_id: int) -> User | None:
        with self.database.connect() as connection:
            return _user(
                connection.execute(
                    f"SELECT {_USER_COLUMNS} FROM users WHERE id=?", (user_id,)
                ).fetchone()
            )

    def list_users(self) -> list[User]:
        with self.database.connect() as connection:
            rows = connection.execute(f"SELECT {_USER_COLUMNS} FROM users ORDER BY id").fetchall()
        return [User(**dict(row)) for row in rows]

    def upsert_invite(self, email: str, role: str, now: str) -> User:
        with self.database.transaction() as connection:
            return self.upsert_invite_in_transaction(connection, email, role, now)

    def upsert_invite_in_transaction(self, connection, email: str, role: str, now: str) -> User:
        connection.execute(
            """
                INSERT INTO users(email, role, status, created_at, signup_source)
                VALUES (?, ?, 'invited', ?, 'admin_invite')
                ON CONFLICT(email) DO UPDATE SET
                    role=excluded.role,
                    status=CASE WHEN users.status='disabled' THEN 'invited' ELSE users.status END
                """,
            (email, role, now),
        )
        row = connection.execute(
            f"SELECT {_USER_COLUMNS} FROM users WHERE email=?", (email,)
        ).fetchone()
        return User(**dict(row))

    def set_upload_quota(self, email: str, quota_bytes: int | None) -> bool:
        with self.database.transaction() as connection:
            return (
                connection.execute(
                    "UPDATE users SET upload_quota_bytes=? WHERE email=?", (quota_bytes, email)
                ).rowcount
                == 1
            )

    def disable(self, email: str, now: str) -> bool:
        with self.database.transaction() as connection:
            row = connection.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
            if row is None:
                return False
            connection.execute("UPDATE users SET status='disabled' WHERE id=?", (row["id"],))
            connection.execute(
                "UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
                (now, row["id"]),
            )
        return True

    def count_codes_since(
        self, *, email: str | None, requester_hash: str | None, since: str
    ) -> int:
        column, value = (
            ("email", email) if email is not None else ("requester_hash", requester_hash)
        )
        with self.database.connect() as connection:
            return connection.execute(
                f"SELECT COUNT(*) FROM auth_login_codes WHERE {column}=? AND created_at>=?",
                (value, since),
            ).fetchone()[0]

    def latest_code_time(self, email: str) -> str | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT MAX(created_at) FROM auth_login_codes WHERE email=?", (email,)
            ).fetchone()
        return row[0]

    def add_code(
        self,
        *,
        email: str,
        code_hash: str,
        requester_hash: str | None,
        created_at: str,
        expires_at: str,
        purpose: str = "login",
        limits: dict | None = None,
        password_hash: str | None = None,
    ) -> int:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if limits:

                def count(sql, args):
                    return connection.execute(sql, args).fetchone()[0]

                if (
                    count(
                        "SELECT COUNT(*) FROM auth_login_codes WHERE email=? AND created_at>?",
                        (email, limits["cooldown"]),
                    )
                    or count(
                        "SELECT COUNT(*) FROM auth_login_codes WHERE email=? AND created_at>=?",
                        (email, limits["since"]),
                    )
                    >= limits["email_cap"]
                    or (
                        requester_hash is not None
                        and count(
                            "SELECT COUNT(*) FROM auth_login_codes "
                            "WHERE requester_hash=? AND created_at>=?",
                            (requester_hash, limits["since"]),
                        )
                        >= limits["requester_cap"]
                    )
                    or (
                        purpose == "signup"
                        and count(
                            "SELECT COUNT(*) FROM auth_login_codes "
                            "WHERE purpose='signup' AND created_at>=?",
                            (limits["day_start"],),
                        )
                        >= limits["signup_cap"]
                    )
                ):
                    raise CodeRateLimited
            # A new code supersedes every earlier open code for the address.
            connection.execute(
                "UPDATE auth_login_codes SET consumed_at=? WHERE email=? AND consumed_at IS NULL",
                (created_at, email),
            )
            cursor = connection.execute(
                """
                INSERT INTO auth_login_codes(
                    email, code_hash, requester_hash, created_at, expires_at, purpose, password_hash
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (email, code_hash, requester_hash, created_at, expires_at, purpose, password_hash),
            )
        return int(cursor.lastrowid)

    def delete_code(self, code_id: int) -> None:
        with self.database.transaction() as connection:
            connection.execute("DELETE FROM auth_login_codes WHERE id=?", (code_id,))

    def open_code(self, email: str, now: str) -> LoginCode | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id, code_hash, attempts, purpose, password_hash FROM auth_login_codes
                WHERE email=? AND consumed_at IS NULL AND expires_at>?
                ORDER BY created_at DESC LIMIT 1
                """,
                (email, now),
            ).fetchone()
        return LoginCode(**dict(row)) if row is not None else None

    def record_failed_attempt(self, code_id: int) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE auth_login_codes SET attempts=attempts+1 WHERE id=?", (code_id,)
            )

    def consume_code_and_open_session(
        self,
        *,
        code_id: int,
        user_id: int,
        token_hash: str,
        now: str,
        expires_at: str,
    ) -> bool:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            user = connection.execute("SELECT status FROM users WHERE id=?", (user_id,)).fetchone()
            if user is None or user["status"] == "disabled":
                return False
            consumed = connection.execute(
                "UPDATE auth_login_codes SET consumed_at=? WHERE id=? AND consumed_at IS NULL "
                "AND expires_at>? AND attempts<5",
                (now, code_id, now),
            ).rowcount
            if consumed != 1:
                return False
            connection.execute(
                """
                INSERT INTO auth_sessions(token_hash, user_id, created_at, expires_at, last_seen_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (token_hash, user_id, now, expires_at, now),
            )
            connection.execute(
                "UPDATE users SET status='active', last_login_at=? WHERE id=?", (now, user_id)
            )
        return True

    def count_signup_codes_since(self, *, since: str, requester_hash: str | None) -> int:
        """Site-wide signup code mails today, optionally narrowed to one requester."""

        if requester_hash is None:
            sql = "SELECT COUNT(*) FROM auth_login_codes WHERE purpose='signup' AND created_at>=?"
            params: tuple = (since,)
        else:
            sql = (
                "SELECT COUNT(*) FROM auth_login_codes "
                "WHERE purpose='signup' AND requester_hash=? AND created_at>=?"
            )
            params = (requester_hash, since)
        with self.database.connect() as connection:
            return connection.execute(sql, params).fetchone()[0]

    def count_self_signup_accounts_since(self, *, since: str) -> int:
        with self.database.connect() as connection:
            return connection.execute(
                "SELECT COUNT(*) FROM users WHERE signup_source='self_signup' AND created_at>=?",
                (since,),
            ).fetchone()[0]

    def register_and_open_session(
        self,
        *,
        code_id: int,
        email: str,
        token_hash: str,
        now: str,
        expires_at: str,
        day_start: str,
        daily_account_cap: int,
        initial_credits: int,
        grant_title: str,
        welcome_identity: str | None = None,
    ) -> User:
        """One atomic self-signup: budget check, code consumption, account, session, grant.

        The budget is checked before the code is consumed, so an exhausted day can
        never leave "code used but no account". The ``users.email`` unique constraint
        is the final guard: a concurrent duplicate registration raises
        ``IntegrityError`` and the whole transaction rolls back.
        """

        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            if (
                connection.execute(
                    "SELECT COUNT(*) FROM users "
                    "WHERE signup_source='self_signup' AND created_at>=?",
                    (day_start,),
                ).fetchone()[0]
                >= daily_account_cap
            ):
                raise SignupBudgetExhausted
            existing = connection.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
            if existing is not None:
                raise EmailAlreadyRegistered
            code_row = connection.execute(
                "SELECT password_hash FROM auth_login_codes "
                "WHERE id=? AND email=? AND purpose='signup'",
                (code_id, email),
            ).fetchone()
            if code_row is None:
                raise EmailAlreadyRegistered
            if (
                welcome_identity
                and connection.execute(
                    "SELECT 1 FROM account_welcome_grants WHERE identity_hash=?",
                    (welcome_identity,),
                ).fetchone()
            ):
                initial_credits = 0
            consumed = connection.execute(
                "UPDATE auth_login_codes SET consumed_at=?,password_hash=NULL "
                "WHERE id=? AND consumed_at IS NULL "
                "AND expires_at>? AND attempts<5",
                (now, code_id, now),
            ).rowcount
            if consumed != 1:
                raise EmailAlreadyRegistered
            cursor = connection.execute(
                """
                INSERT INTO users(email, role, status, created_at, last_login_at,
                                  signup_source, password_hash)
                VALUES (?, 'member', 'active', ?, ?, 'self_signup', ?)
                """,
                (email, now, now, code_row["password_hash"]),
            )
            user_id = int(cursor.lastrowid)
            connection.execute(
                """
                INSERT INTO auth_sessions(token_hash, user_id, created_at, expires_at, last_seen_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (token_hash, user_id, now, expires_at, now),
            )
            connection.execute(
                """
                INSERT INTO user_credits (user_id, balance, total_earned, total_spent,
                                          last_checkin_date, created_at, updated_at)
                VALUES (?, ?, ?, 0, NULL, ?, ?)
                """,
                (user_id, initial_credits, initial_credits, now, now),
            )
            if welcome_identity and initial_credits:
                connection.execute(
                    "INSERT OR IGNORE INTO account_welcome_grants(identity_hash,granted_at) "
                    "VALUES(?,?)",
                    (welcome_identity, now),
                )
            connection.execute(
                """
                INSERT INTO credit_transactions (user_id, amount, action_type, title,
                                                 reference_id, balance_after, expires_at,
                                                 created_at)
                VALUES (?, ?, 'initial_grant', ?, ?, ?, NULL, ?)
                """,
                (
                    user_id,
                    initial_credits,
                    grant_title if initial_credits else "此邮箱已领取过注册礼包",
                    f"self_signup:{user_id}",
                    initial_credits,
                    now,
                ),
            )
            row = connection.execute(
                f"SELECT {_USER_COLUMNS} FROM users WHERE id=?", (user_id,)
            ).fetchone()
        assert row is not None
        return User(**dict(row))

    def session(self, token_hash: str, now: str) -> Session | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT user_id, expires_at, last_seen_at FROM auth_sessions
                WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?
                """,
                (token_hash, now),
            ).fetchone()
        return Session(**dict(row)) if row is not None else None

    def session_with_user(self, token_hash: str, now: str) -> tuple[Session, User] | None:
        user_cols = ", ".join(f"u.{col.strip()}" for col in _USER_COLUMNS.split(","))
        with self.database.connect() as connection:
            row = connection.execute(
                f"""
                SELECT s.user_id, s.expires_at, s.last_seen_at, {user_cols}
                FROM auth_sessions s
                JOIN users u ON u.id=s.user_id
                WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>?
                """,  # noqa: S608 - _USER_COLUMNS is a constant column list
                (token_hash, now),
            ).fetchone()
        if row is None:
            return None
        data = dict(row)
        session = Session(
            user_id=int(data["user_id"]),
            expires_at=str(data["expires_at"]),
            last_seen_at=str(data["last_seen_at"]),
        )
        user = User(**{col.strip(): data[col.strip()] for col in _USER_COLUMNS.split(",")})
        return session, user

    def extend_session(self, token_hash: str, *, now: str, expires_at: str) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE auth_sessions SET last_seen_at=?, expires_at=? WHERE token_hash=?",
                (now, expires_at, token_hash),
            )

    def revoke_session(self, token_hash: str, now: str) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE auth_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
                (now, token_hash),
            )
