"""Account administration input policy and the single transactional write owner."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from podcast_news_lab.accounts.admin_models import AdminUserError
from podcast_news_lab.accounts.admin_query_store import AdminUserQueryStore
from podcast_news_lab.accounts.admin_store import AdminUserStore
from podcast_news_lab.accounts.service import normalize_email


class AdminUserService:
    def __init__(self, store: AdminUserStore, queries: AdminUserQueryStore) -> None:
        self.store, self.queries = store, queries

    def page(self, actor_id: int, **query) -> dict:
        return self.queries.page(actor_id, **query)

    def detail(self, actor_id: int, user_id: int) -> dict:
        result = self.queries.detail(actor_id, user_id)
        if result is None:
            raise AdminUserError("没有这个用户。", 404)
        return result

    def perform(
        self, actor_id: int, user_id: int, command: dict[str, Any], *, legacy=False
    ) -> dict:
        command = dict(command)
        command["request_id"] = str(UUID(str(command["request_id"])))
        command["reason"] = command["reason"].strip()
        if not command["reason"] or len(command["reason"]) > 200:
            raise AdminUserError("请填写1到200字的操作原因。", 400)
        action = command["action"]
        if not legacy and not command.get("expected_created_at"):
            raise AdminUserError("请刷新用户记录后再操作。", 400)
        if action == "credits":
            mode, amount = command.get("mode"), command.get("amount")
            if (
                mode not in ("add", "deduct", "set")
                or type(amount) is not int
                or not 0 <= amount <= 1_000_000
            ):
                raise AdminUserError("积分调整参数不正确。", 400)
            if mode != "set" and amount == 0:
                raise AdminUserError("增加或扣减的积分必须大于0。", 400)
            if mode == "set" and not legacy and command.get("expected_balance") is None:
                raise AdminUserError("请先读取当前余额再设定积分。", 400)
        elif action in ("disable", "restore", "revoke_sessions", "role"):
            if not legacy and (
                command.get("expected_status") is None or command.get("expected_role") is None
            ):
                raise AdminUserError("请刷新账号状态后再操作。", 400)
            if action == "role" and command.get("role") not in ("admin", "member"):
                raise AdminUserError("请选择有效的用户权限。", 400)
        else:
            raise AdminUserError("不支持此管理操作。", 400)
        return self.store.perform(actor_id, user_id, command, datetime.now(UTC).isoformat())

    def legacy_invite(self, actor_id: int, email: str, role: str) -> dict:
        return self.store.legacy_invite(
            actor_id, normalize_email(email), role, datetime.now(UTC).isoformat()
        )

    def legacy_disable(self, actor_id: int, email: str) -> dict:
        user = self.store.accounts.user_by_email(normalize_email(email))
        if user is None:
            raise AdminUserError("没有这个用户。", 404)
        return self.perform(
            actor_id,
            user.id,
            {"request_id": str(uuid4()), "action": "disable", "reason": "兼容入口停用账号"},
            legacy=True,
        )

    def legacy_credits(self, actor_id: int, user_id: int, balance: int, reason: str) -> dict:
        result = self.perform(
            actor_id,
            user_id,
            {
                "request_id": str(uuid4()),
                "action": "credits",
                "mode": "set",
                "amount": balance,
                "reason": reason,
            },
            legacy=True,
        )
        return {key: result[key] for key in ("user_id", "previous", "balance")}
