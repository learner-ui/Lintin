"""Paged operational views of all hosted users, without private episode data."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

from podcast_news_lab.accounts.credits_store import INITIAL_GRANT
from podcast_news_lab.db import Database

_SELECT = """
SELECT u.id,u.email,u.display_name,u.role,u.status,u.signup_source,u.created_at,u.last_login_at,
       u.password_hash IS NOT NULL AS has_password,
       COALESCE(c.balance, :initial) AS balance, c.user_id IS NOT NULL AS balance_initialized,
       (SELECT count(*) FROM auth_sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL
        AND datetime(s.expires_at)>datetime(:now)) AS sessions,
       (SELECT count(*) FROM processing_jobs j WHERE j.user_id=u.id
        AND datetime(j.created_at)>=datetime(:since)) AS jobs_24h,
       (SELECT count(*) FROM processing_jobs j WHERE j.user_id=u.id
        AND datetime(j.created_at)>=datetime(:since) AND j.status IN ('FAILED','STALE'))
        AS failed_jobs_24h,
       (SELECT count(*) FROM ai_runs a WHERE a.user_id=u.id
        AND datetime(a.started_at)>=datetime(:since)) AS ai_runs_24h,
       (SELECT COALESCE(SUM(-t.amount),0) FROM credit_transactions t WHERE t.user_id=u.id
        AND datetime(t.created_at)>=datetime(:since) AND t.amount<0
        AND t.action_type<>'manual_adjustment') AS debited_24h
FROM users u LEFT JOIN user_credits c ON c.user_id=u.id
"""


def _project(row: Any, actor_id: int, active_admins: int) -> dict[str, Any]:
    user = dict(row)
    self = user["id"] == actor_id
    protected = self or user["id"] == 1
    last_admin = user["role"] == "admin" and user["status"] == "active" and active_admins <= 1
    return {
        **user,
        "is_self": self,
        "can_disable": not protected and not last_admin and user["status"] != "disabled",
        "can_restore": not self and user["status"] == "disabled",
        "can_change_role": not protected and not last_admin and user["status"] == "active",
        "can_revoke_sessions": not protected and user["status"] != "disabled",
    }


class AdminUserQueryStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    @staticmethod
    def _params(now: datetime) -> dict[str, Any]:
        return {
            "now": now.isoformat(),
            "since": (now - timedelta(hours=24)).isoformat(),
            "initial": INITIAL_GRANT,
        }

    @staticmethod
    def _summary(connection, params) -> dict[str, int]:
        row = connection.execute(
            "SELECT count(*) total, COALESCE(sum(status='active'),0) active, "
            "COALESCE(sum(status='disabled'),0) disabled, "
            "COALESCE(sum(status='invited'),0) invited, "
            "COALESCE(sum(role='admin' AND status='active'),0) active_admins, "
            "COALESCE(sum(datetime(created_at)>=datetime(:since) AND last_login_at IS NOT NULL),0) "
            "registered_24h FROM users",
            params,
        ).fetchone()
        return dict(row)

    def page(
        self,
        actor_id: int,
        *,
        q="",
        status="all",
        role="all",
        source="all",
        sort="created",
        page=1,
        page_size=20,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        params = self._params(now or datetime.now(UTC))
        clauses = []
        if q:
            escaped = q.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            params.update(search=f"%{escaped}%", exact_id=q)
            clauses.append(
                "(lower(u.email) LIKE :search ESCAPE '\\' OR "
                "lower(COALESCE(u.display_name,'')) LIKE :search ESCAPE '\\' "
                "OR CAST(u.id AS TEXT)=:exact_id)"
            )
        for name, column, value in (
            ("status", "status", status),
            ("role", "role", role),
            ("source", "signup_source", source),
        ):
            if value != "all":
                clauses.append(f"u.{column}=:{name}")
                params[name] = value
        where = " WHERE " + " AND ".join(clauses) if clauses else ""
        order = {
            "created": "datetime(u.created_at) DESC,u.id DESC",
            "credits": "balance DESC,u.id DESC",
            "usage": "debited_24h DESC,u.id DESC",
        }[sort]
        with self.database.connect() as connection:
            connection.execute("BEGIN")
            summary = self._summary(connection, params)
            total = connection.execute("SELECT count(*) FROM users u" + where, params).fetchone()[0]
            page = max(1, min(page, (total + page_size - 1) // page_size))
            params.update(limit=page_size, offset=(page - 1) * page_size)
            rows = connection.execute(
                _SELECT + where + " ORDER BY " + order + " LIMIT :limit OFFSET :offset", params
            ).fetchall()
        return {
            "users": [_project(row, actor_id, summary["active_admins"]) for row in rows],
            "total": total,
            "page": page,
            "page_size": page_size,
            "summary": summary,
        }

    def detail(self, actor_id: int, user_id: int) -> dict[str, Any] | None:
        params = {**self._params(datetime.now(UTC)), "id": user_id}
        with self.database.connect() as connection:
            connection.execute("BEGIN")
            summary = self._summary(connection, params)
            row = connection.execute(_SELECT + " WHERE u.id=:id", params).fetchone()
            if row is None:
                return None
            credits = connection.execute(
                "SELECT id,amount,action_type,balance_after,created_at FROM credit_transactions "
                "WHERE user_id=? ORDER BY id DESC LIMIT 20",
                (user_id,),
            ).fetchall()
            audit = connection.execute(
                "SELECT id,actor_user_id,action,reason,before_json,after_json,created_at "
                "FROM admin_user_actions WHERE target_user_id=? ORDER BY id DESC LIMIT 20",
                (user_id,),
            ).fetchall()
        records = []
        for item in audit:
            data = dict(item)
            data["before"] = json.loads(data.pop("before_json"))
            data["after"] = json.loads(data.pop("after_json"))
            records.append(data)
        return {
            "user": _project(row, actor_id, summary["active_admins"]),
            "credits": [dict(item) for item in credits],
            "audit": records,
        }
