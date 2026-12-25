"""Store and transaction operations for user credits (ADR 0001 §7, 2026-10-27).

Every balance change is one row in the immutable `credit_transactions` ledger, written in the
same transaction as the balance. The pricing rules live in `credits_service`.
"""

from __future__ import annotations

import math
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

from podcast_news_lab.accounts.actor import LOCAL_OWNER, current_actor
from podcast_news_lab.db import Database

# Beijing time zone for daily check-in boundaries
BEIJING_TZ = timezone(timedelta(hours=8))
INITIAL_GRANT = 100
INITIAL_GRANT_TITLE = "新用户注册体验礼包 (100积分)"


def _now_beijing() -> datetime:
    return datetime.now(BEIJING_TZ)


def _iso(dt: datetime) -> str:
    return dt.isoformat()


class InsufficientCreditsError(Exception):
    """Raised when a user does not have enough balance for an action."""

    def __init__(self, required: int, available: int) -> None:
        super().__init__(f"积分不足：需要 {required} 积分，当前可用 {available} 积分。")
        self.required = required
        self.available = available


class CreditsUserNotFound(LookupError):
    """Credits only belong to existing accounts; they never create one."""


class CreditsStore:
    """Store for user credits, check-ins and the immutable transaction ledger."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def _require_user(self, conn: sqlite3.Connection, user_id: int, now_str: str) -> None:
        """Hosted accounts come only from invitations. The local app has one owner and no
        account system, so its owner row is the single one created here."""
        if conn.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
            return
        if current_actor().hosted or user_id != LOCAL_OWNER.user_id:
            raise CreditsUserNotFound(f"user {user_id} does not exist")
        conn.execute(
            "INSERT INTO users (id, email, role, status, created_at) "
            "VALUES (?, 'local-owner@localhost', 'admin', 'active', ?)",
            (user_id, now_str),
        )

    def _account(self, conn: sqlite3.Connection, user_id: int, now_str: str) -> sqlite3.Row:
        self._require_user(conn, user_id, now_str)
        row = conn.execute("SELECT * FROM user_credits WHERE user_id = ?", (user_id,)).fetchone()
        if row is not None:
            return row
        conn.execute(
            """
            INSERT INTO user_credits (user_id, balance, total_earned, total_spent,
                                      last_checkin_date, created_at, updated_at)
            VALUES (?, ?, ?, 0, NULL, ?, ?)
            """,
            (user_id, INITIAL_GRANT, INITIAL_GRANT, now_str, now_str),
        )
        conn.execute(
            """
            INSERT INTO credit_transactions (user_id, amount, action_type, title, reference_id,
                                             balance_after, expires_at, created_at)
            VALUES (?, ?, 'initial_grant', ?, NULL, ?, NULL, ?)
            """,
            (user_id, INITIAL_GRANT, INITIAL_GRANT_TITLE, INITIAL_GRANT, now_str),
        )
        created = conn.execute(
            "SELECT * FROM user_credits WHERE user_id = ?", (user_id,)
        ).fetchone()
        assert created is not None
        return created

    @staticmethod
    def _projection(row: sqlite3.Row) -> dict[str, Any]:
        result = dict(row)
        result["checked_in_today"] = result.get("last_checkin_date") == _now_beijing().strftime(
            "%Y-%m-%d"
        )
        return result

    def get_or_create(self, user_id: int) -> dict[str, Any]:
        """Fetch user credits, initializing the 100-credit welcome grant on first use."""
        with self.database.transaction() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = self._account(conn, user_id, _iso(_now_beijing()))
        return self._projection(row)

    def checkin(self, user_id: int) -> tuple[bool, str, dict[str, Any]]:
        """Perform daily check-in.

        Awards 1 credit on weekdays (Mon-Fri) and 2 credits on weekends (Sat-Sun).
        """
        now_dt = _now_beijing()
        now_str = _iso(now_dt)
        today_date = now_dt.strftime("%Y-%m-%d")
        expires_at_str = _iso(now_dt + timedelta(days=30))
        # weekday() is 0 for Monday, 6 for Sunday
        reward = 2 if now_dt.weekday() in (5, 6) else 1

        with self.database.transaction() as conn:
            conn.execute("BEGIN IMMEDIATE")
            current = self._account(conn, user_id, now_str)
            if current["last_checkin_date"] == today_date:
                return False, "今日已完成签到，明天再来吧！", self._projection(current)
            new_balance = int(current["balance"]) + reward
            conn.execute(
                """
                UPDATE user_credits
                SET balance = ?, total_earned = total_earned + ?, last_checkin_date = ?,
                    updated_at = ?
                WHERE user_id = ?
                """,
                (new_balance, reward, today_date, now_str, user_id),
            )
            conn.execute(
                """
                INSERT INTO credit_transactions (user_id, amount, action_type, title,
                                                 reference_id, balance_after, expires_at,
                                                 created_at)
                VALUES (?, ?, 'daily_checkin', ?, NULL, ?, ?, ?)
                """,
                (user_id, reward, f"每日签到打卡 (+{reward}积分)", new_balance, expires_at_str,
                 now_str),
            )  # fmt: skip
            updated = conn.execute(
                "SELECT * FROM user_credits WHERE user_id = ?", (user_id,)
            ).fetchone()
        assert updated is not None
        return True, f"签到成功！+{reward} 积分已到账（30天有效）", self._projection(updated)

    def estimate_cost(self, duration_seconds: float | None) -> dict[str, Any]:
        """Estimate required credits for transcription and AI processing.

        Rule: 1.6 credits per minute, minimum 10 credits.
        """
        dur = max(0.0, float(duration_seconds or 0.0))
        minutes = max(1, math.ceil(dur / 60.0))
        required = max(10, round(minutes * 1.6))
        return {
            "duration_seconds": dur,
            "duration_minutes": minutes,
            "required_credits": required,
            "rate_per_minute": 1.6,
        }

    def get_episode_estimate(self, episode_id: int) -> dict[str, Any] | None:
        """Fetch episode duration and return cost estimate, or None if not found."""
        with self.database.connect() as conn:
            row = conn.execute(
                "SELECT id, title, duration_seconds FROM episodes WHERE id = ?",
                (episode_id,),
            ).fetchone()
        if row is None:
            return None
        dur = float(row["duration_seconds"] or 0.0)
        estimate = self.estimate_cost(dur)
        return {
            "episode_id": episode_id,
            "episode_title": row["title"],
            "duration_seconds": dur,
            "duration_minutes": estimate["duration_minutes"],
            "required_credits": int(estimate["required_credits"]),
            "rate_per_minute": estimate["rate_per_minute"],
        }

    def apply(
        self,
        user_id: int,
        *,
        amount: int,
        action_type: str,
        title: str,
        reference_id: str | None = None,
        once: bool = False,
        refund: bool = False,
    ) -> dict[str, Any] | None:
        """Write one signed ledger entry and its balance change atomically.

        A debit larger than the balance raises InsufficientCreditsError. A refund returns spent
        credits (lowers total_spent); any other credit counts as earned. With `once`, an entry
        with the same action and reference is written at most once (returns None if present).
        """
        with self.database.transaction() as conn:
            # All balance writers acquire the write snapshot before reading it;
            # concurrent spending/checkin/admin adjustments cannot overwrite one another.
            conn.execute("BEGIN IMMEDIATE")
            return self.apply_in_transaction(
                conn,
                user_id,
                amount=amount,
                action_type=action_type,
                title=title,
                reference_id=reference_id,
                once=once,
                refund=refund,
            )

    def balance_in_transaction(self, conn: sqlite3.Connection, user_id: int) -> int:
        return int(self._account(conn, user_id, _iso(_now_beijing()))["balance"])

    def apply_in_transaction(
        self,
        conn: sqlite3.Connection,
        user_id: int,
        *,
        amount: int,
        action_type: str,
        title: str,
        reference_id: str | None = None,
        once: bool = False,
        refund: bool = False,
    ) -> dict[str, Any] | None:
        """Same ledger writer when another account operation owns the transaction."""
        now_str = _iso(_now_beijing())
        row = self._account(conn, user_id, now_str)
        if (
            once
            and reference_id is not None
            and conn.execute(
                "SELECT 1 FROM credit_transactions WHERE action_type=? AND reference_id=?",
                (action_type, reference_id),
            ).fetchone()
        ):
            return None
        balance = int(row["balance"])
        if amount < 0 and balance < -amount:
            raise InsufficientCreditsError(required=-amount, available=balance)
        new_balance = balance + amount
        earned = amount if amount > 0 and not refund else 0
        spent = -amount if amount < 0 else -amount if refund else 0
        conn.execute(
            """
                UPDATE user_credits
                SET balance = ?, total_earned = total_earned + ?,
                    total_spent = MAX(0, total_spent + ?), updated_at = ?
                WHERE user_id = ?
                """,
            (new_balance, earned, spent, now_str, user_id),
        )
        conn.execute(
            """
                INSERT INTO credit_transactions (user_id, amount, action_type, title,
                                                 reference_id, balance_after, expires_at,
                                                 created_at)
                VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
                """,
            (user_id, amount, action_type, title, reference_id, new_balance, now_str),
        )
        updated = conn.execute(
            "SELECT * FROM user_credits WHERE user_id = ?", (user_id,)
        ).fetchone()
        assert updated is not None
        return self._projection(updated)

    def adjust_balance(
        self,
        user_id: int,
        *,
        add: int | None,
        set_to: int | None,
        reason: str,
    ) -> tuple[int, int]:
        with self.database.transaction() as conn:
            conn.execute("BEGIN IMMEDIATE")
            before = self.balance_in_transaction(conn, user_id)
            delta = add if add is not None else int(set_to or 0) - before
            if delta:
                self.apply_in_transaction(
                    conn,
                    user_id,
                    amount=delta,
                    action_type="manual_adjustment",
                    title=reason,
                )
            return before, before + delta

    def deduct(
        self,
        user_id: int,
        *,
        amount: int,
        action_type: str,
        title: str,
        reference_id: str | None = None,
    ) -> dict[str, Any]:
        """Atomically deduct credits and write the ledger entry."""
        if amount <= 0:
            return self.get_or_create(user_id)
        result = self.apply(
            user_id, amount=-amount, action_type=action_type, title=title,
            reference_id=reference_id,
        )  # fmt: skip
        assert result is not None
        return result

    def refund(
        self,
        user_id: int,
        *,
        amount: int,
        title: str,
        reference_id: str | None = None,
    ) -> dict[str, Any] | None:
        """Return credits for work that did not happen; once per reference."""
        if amount <= 0:
            return self.get_or_create(user_id)
        return self.apply(
            user_id,
            amount=amount,
            action_type="manual_adjustment",
            title=f"任务异常退款：{title}",
            reference_id=reference_id,
            once=reference_id is not None,
            refund=True,
        )

    def entries(
        self,
        *,
        action_type: str,
        reference_like: str,
        user_id: int | None = None,
    ) -> list[dict[str, Any]]:
        """Ledger rows of one kind whose reference matches a LIKE pattern, oldest first."""
        with self.database.connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM credit_transactions
                WHERE action_type=? AND reference_id LIKE ? AND (? IS NULL OR user_id=?)
                ORDER BY id
                """,
                (action_type, reference_like, user_id, user_id),
            ).fetchall()
        return [dict(row) for row in rows]

    def run_statuses(self, confirmation_ids: list[str]) -> dict[str, str]:
        """Status of the ASR runs created for these confirmation ids."""
        if not confirmation_ids:
            return {}
        placeholders = ",".join("?" for _ in confirmation_ids)
        with self.database.connect() as conn:
            rows = conn.execute(
                f"SELECT confirmation_id, status FROM asr_runs "  # noqa: S608 - placeholders
                f"WHERE confirmation_id IN ({placeholders})",
                confirmation_ids,
            ).fetchall()
        return {str(row["confirmation_id"]): str(row["status"]) for row in rows}

    def processed_by(self, user_id: int, episode_id: int) -> bool:
        """The user requested this episode's processing, or uploaded it privately."""
        with self.database.connect() as conn:
            requested = conn.execute(
                "SELECT 1 FROM user_episode_processing_requests WHERE user_id=? AND episode_id=?",
                (user_id, episode_id),
            ).fetchone()
            owned = conn.execute(
                "SELECT 1 FROM episode_private_access WHERE user_id=? AND episode_id=?",
                (user_id, episode_id),
            ).fetchone()
        return bool(requested or owned)

    def balances(self) -> dict[int, int]:
        """Every account's balance, for the admin member list."""
        with self.database.connect() as conn:
            return {
                int(row["user_id"]): int(row["balance"])
                for row in conn.execute("SELECT user_id, balance FROM user_credits")
            }

    def processing_attributed(self, episode_id: int) -> bool:
        """Someone holds a processing record for the episode: a request, charge or upload."""
        with self.database.connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM user_episode_processing_requests WHERE episode_id=? "
                "UNION ALL SELECT 1 FROM episode_private_access WHERE episode_id=? "
                "UNION ALL SELECT 1 FROM credit_transactions "
                "WHERE action_type='transcribe_process' AND reference_id LIKE ? LIMIT 1",
                (episode_id, episode_id, f"episode:{episode_id}:asr:%"),
            ).fetchone()
        return row is not None

    def list_transactions(self, user_id: int, limit: int = 50) -> list[dict[str, Any]]:
        """List recent credit ledger transactions for user."""
        with self.database.connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM credit_transactions
                WHERE user_id = ?
                ORDER BY id DESC
                LIMIT ?
                """,
                (user_id, max(1, min(limit, 200))),
            ).fetchall()
        return [dict(r) for r in rows]

    def list_checkin_dates(self, user_id: int) -> list[str]:
        """Return list of distinct YYYY-MM-DD dates user has checked in."""
        with self.database.connect() as conn:
            rows = conn.execute(
                """
                SELECT DISTINCT substr(created_at, 1, 10) as checkin_date
                FROM credit_transactions
                WHERE user_id = ? AND action_type = 'daily_checkin'
                ORDER BY checkin_date ASC
                """,
                (user_id,),
            ).fetchall()
        return [str(r["checkin_date"]) for r in rows if r["checkin_date"]]
