"""Serialized account administration with ledger and audit committed together."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from typing import Any
from uuid import uuid4

from podcast_news_lab.accounts.admin_models import AdminUserError
from podcast_news_lab.accounts.credits_store import INITIAL_GRANT, CreditsStore
from podcast_news_lab.accounts.store import AccountStore
from podcast_news_lab.db import Database


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


class AdminUserStore:
    def __init__(self, database: Database, accounts: AccountStore, credits: CreditsStore) -> None:
        self.database, self.accounts, self.credits = database, accounts, credits

    @staticmethod
    def _actor(connection, actor_id: int) -> None:
        if not connection.execute(
            "SELECT 1 FROM users WHERE id=? AND role='admin' AND status='active'",
            (actor_id,),
        ).fetchone():
            raise AdminUserError("管理员身份已改变，请重新登录。", 403)

    @staticmethod
    def _state(connection, user_id: int) -> dict[str, Any]:
        row = connection.execute(
            "SELECT u.status,u.role,COALESCE(c.balance,?) balance, "
            "(SELECT count(*) FROM auth_sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL "
            "AND datetime(s.expires_at)>datetime('now')) sessions FROM users u "
            "LEFT JOIN user_credits c ON c.user_id=u.id WHERE u.id=?",
            (INITIAL_GRANT, user_id),
        ).fetchone()
        if row is None:
            raise AdminUserError("没有这个用户。", 404)
        return dict(row)

    @staticmethod
    def _record(connection, actor_id, target_id, command, before, after, result, now) -> None:
        fingerprint = hashlib.sha256(_json({"target": target_id, **command}).encode()).hexdigest()
        connection.execute(
            "INSERT INTO admin_user_actions(request_id,actor_user_id,target_user_id,action,reason,"
            "payload_sha256,before_json,after_json,result_json,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                str(command["request_id"]),
                actor_id,
                target_id,
                command["action"],
                command["reason"],
                fingerprint,
                _json(before),
                _json(after),
                _json(result),
                now,
            ),
        )

    def _perform(self, connection, actor_id: int, target_id: int, command: dict, now: str) -> dict:
        fingerprint = hashlib.sha256(_json({"target": target_id, **command}).encode()).hexdigest()
        prior = connection.execute(
            "SELECT payload_sha256,result_json FROM admin_user_actions "
            "WHERE actor_user_id=? AND request_id=?",
            (actor_id, str(command["request_id"])),
        ).fetchone()
        if prior:
            if prior["payload_sha256"] != fingerprint:
                raise AdminUserError("这次操作编号已用于其他内容，请重新打开操作窗口。")
            return {**json.loads(prior["result_json"]), "replayed": True}
        if command.get("expected_created_at") is not None:
            identity = connection.execute(
                "SELECT created_at FROM users WHERE id=?", (target_id,)
            ).fetchone()
            if identity is None:
                raise AdminUserError("没有这个用户。", 404)
            if identity["created_at"] != command["expected_created_at"]:
                raise AdminUserError("用户记录已改变，请刷新后重新选择账号。")
        before = self._state(connection, target_id)
        action = command["action"]
        for field in ("status", "role"):
            expected = command.get("expected_" + field)
            if expected is not None and expected != before[field]:
                raise AdminUserError("账号状态或权限已改变，请刷新后再操作。")
        if action in ("disable", "role", "revoke_sessions") and target_id in (actor_id, 1):
            raise AdminUserError("不能对当前管理员或维护账号执行此操作。", 400)
        if (
            action in ("disable", "role")
            and before["role"] == "admin"
            and before["status"] == "active"
        ):
            count = connection.execute(
                "SELECT count(*) FROM users WHERE role='admin' AND status='active'"
            ).fetchone()[0]
            if count <= 1:
                raise AdminUserError("必须保留至少一个可用的管理员账号。")
        changed = False
        if action == "credits":
            amount, mode = command["amount"], command["mode"]
            balance = self.credits.balance_in_transaction(connection, target_id)
            if (
                mode == "set"
                and command.get("expected_balance") is not None
                and command["expected_balance"] != balance
            ):
                raise AdminUserError("积分余额已改变，请刷新后再设定。")
            delta = amount - balance if mode == "set" else amount if mode == "add" else -amount
            if not 0 <= balance + delta <= 1_000_000:
                raise AdminUserError("调整后积分需在0到1000000之间。", 400)
            if delta:
                self.credits.apply_in_transaction(
                    connection,
                    target_id,
                    amount=delta,
                    action_type="manual_adjustment",
                    title=command["reason"],
                    reference_id=f"admin:{actor_id}:{command['request_id']}",
                )
                changed = True
        elif action == "disable":
            changed = before["status"] != "disabled"
            connection.execute("UPDATE users SET status='disabled' WHERE id=?", (target_id,))
            connection.execute(
                "UPDATE auth_login_codes SET consumed_at=? WHERE consumed_at IS NULL "
                "AND email=(SELECT email FROM users WHERE id=?)",
                (now, target_id),
            )
        elif action == "restore":
            if before["status"] != "disabled":
                raise AdminUserError("账号已经可以使用，请刷新列表。")
            connection.execute(
                "UPDATE users SET status=CASE WHEN last_login_at IS NULL THEN 'invited' "
                "ELSE 'active' END WHERE id=?",
                (target_id,),
            )
            changed = True
        elif action == "role":
            if before["status"] != "active":
                raise AdminUserError("请先恢复并激活账号，再调整权限。")
            changed = before["role"] != command["role"]
            connection.execute("UPDATE users SET role=? WHERE id=?", (command["role"], target_id))
        if action in ("disable", "restore", "revoke_sessions", "role"):
            revoked = connection.execute(
                "UPDATE auth_sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL",
                (now, target_id),
            ).rowcount
            changed = changed or revoked > 0
        after = self._state(connection, target_id)
        result = {
            "user_id": target_id,
            "action": action,
            "previous": before["balance"],
            **after,
            "changed": changed,
            "replayed": False,
        }
        self._record(connection, actor_id, target_id, command, before, after, result, now)
        return result

    def perform(self, actor_id: int, target_id: int, command: dict, now: str) -> dict:
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._actor(connection, actor_id)
            return self._perform(connection, actor_id, target_id, command, now)

    def legacy_invite(self, actor_id: int, email: str, role: str, now: str) -> dict:
        """Compatibility only: never let re-inviting an address change its role."""
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            self._actor(connection, actor_id)
            old = connection.execute(
                "SELECT id,role,status FROM users WHERE email=?", (email,)
            ).fetchone()
            if old and old["role"] != role:
                raise AdminUserError("该账号已存在，请从用户管理中调整权限。")
            command = {
                "request_id": str(uuid4()),
                "reason": "兼容入口恢复账号",
                "action": "restore",
            }
            if old and old["status"] == "disabled":
                self._perform(connection, actor_id, old["id"], command, now)
            user = self.accounts.upsert_invite_in_transaction(connection, email, role, now)
            if old is None:
                command.update(action="invite", reason="管理员创建待激活账号")
                after = self._state(connection, user.id)
                self._record(connection, actor_id, user.id, command, {}, after, after, now)
            return asdict(user)
