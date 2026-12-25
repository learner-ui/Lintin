"""SQLite persistence for OpenAI-compatible provider profiles."""

from __future__ import annotations

from typing import Any

from podcast_news_lab.db import Database, now_iso


class AIProviderStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def ensure_defaults(self) -> list[dict[str, Any]]:
        timestamp = now_iso()
        with self.database.connect() as connection:
            count = int(connection.execute("SELECT COUNT(*) FROM ai_providers").fetchone()[0])
            if count == 0:
                connection.execute(
                    """
                    INSERT INTO ai_providers(
                        secret_account, provider_name, base_url, api_mode, model,
                        reasoning_effort, enabled, is_active, created_at, updated_at
                    ) VALUES ('default', 'OpenAI Compatible', '', 'auto', '',
                              'default', 0, 1, ?, ?)
                    """,
                    (timestamp, timestamp),
                )
            active_count = int(
                connection.execute(
                    "SELECT COUNT(*) FROM ai_providers WHERE is_active=1"
                ).fetchone()[0]
            )
            if active_count == 0:
                first_id = int(connection.execute("SELECT MIN(id) FROM ai_providers").fetchone()[0])
                connection.execute(
                    "UPDATE ai_providers SET is_active=1, updated_at=? WHERE id=?",
                    (timestamp, first_id),
                )
            rows = connection.execute(
                "SELECT * FROM ai_providers ORDER BY is_active DESC, id ASC"
            ).fetchall()
        return [dict(row) for row in rows]

    def get(self, provider_id: int | None = None) -> dict[str, Any] | None:
        self.ensure_defaults()
        with self.database.connect() as connection:
            if provider_id is None:
                row = connection.execute(
                    "SELECT * FROM ai_providers WHERE is_active=1 LIMIT 1"
                ).fetchone()
            else:
                row = connection.execute(
                    "SELECT * FROM ai_providers WHERE id=?", (provider_id,)
                ).fetchone()
        return dict(row) if row is not None else None

    def update(
        self,
        provider_id: int,
        *,
        provider_name: str,
        base_url: str,
        api_mode: str,
        model: str,
        reasoning_effort: str,
        enabled: bool,
    ) -> None:
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE ai_providers SET provider_name=?, base_url=?, api_mode=?,
                    model=?, reasoning_effort=?, enabled=?, updated_at=? WHERE id=?
                """,
                (
                    provider_name,
                    base_url,
                    api_mode,
                    model,
                    reasoning_effort,
                    int(enabled),
                    now_iso(),
                    provider_id,
                ),
            )

    def create(
        self,
        *,
        secret_account: str,
        provider_name: str,
        base_url: str,
        api_mode: str,
        model: str,
        reasoning_effort: str,
        enabled: bool,
        is_active: bool,
    ) -> int:
        timestamp = now_iso()
        with self.database.connect() as connection:
            if is_active:
                connection.execute(
                    "UPDATE ai_providers SET is_active=0, updated_at=? WHERE is_active=1",
                    (timestamp,),
                )
            cursor = connection.execute(
                """
                INSERT INTO ai_providers(
                    secret_account, provider_name, base_url, api_mode, model,
                    reasoning_effort, enabled, is_active, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    secret_account,
                    provider_name,
                    base_url,
                    api_mode,
                    model,
                    reasoning_effort,
                    int(enabled),
                    int(is_active),
                    timestamp,
                    timestamp,
                ),
            )
            return int(cursor.lastrowid)

    def activate(self, provider_id: int) -> None:
        timestamp = now_iso()
        with self.database.connect() as connection:
            connection.execute(
                "UPDATE ai_providers SET is_active=0, updated_at=? WHERE is_active=1",
                (timestamp,),
            )
            connection.execute(
                "UPDATE ai_providers SET is_active=1, updated_at=? WHERE id=?",
                (timestamp, provider_id),
            )

    def record_test(self, provider_id: int, *, status: str, message: str) -> None:
        timestamp = now_iso()
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE ai_providers SET last_tested_at=?, last_test_status=?,
                    last_test_message=?, updated_at=? WHERE id=?
                """,
                (timestamp, status, message, timestamp, provider_id),
            )

    def delete(self, provider_id: int) -> None:
        from podcast_news_lab.ai.errors import AIProviderConflict

        with self.database.transaction() as connection:
            active = connection.execute(
                "SELECT is_active FROM ai_providers WHERE id=?", (provider_id,)
            ).fetchone()
            if active and active["is_active"]:
                raise AIProviderConflict("请先启用另一个服务，再删除当前服务")
            running = connection.execute(
                "SELECT 1 FROM ai_runs WHERE provider_id=? AND status='RUNNING' LIMIT 1",
                (provider_id,),
            ).fetchone()
            if running:
                raise AIProviderConflict("该服务仍有运行中的任务，请完成后再删除")
            # Preserve the run's immutable provider/model/output audit fields.
            connection.execute(
                "UPDATE ai_runs SET provider_id=NULL WHERE provider_id=?", (provider_id,)
            )
            connection.execute("DELETE FROM ai_providers WHERE id=?", (provider_id,))

    # Extra keys (rotation pool) ------------------------------------------------------------

    def list_keys(self, provider_id: int) -> list[dict[str, Any]]:
        with self.database.connect() as connection:
            rows = connection.execute(
                "SELECT * FROM ai_provider_keys WHERE provider_id=? ORDER BY id", (provider_id,)
            ).fetchall()
        return [dict(row) for row in rows]

    def create_key(self, provider_id: int, *, label: str, secret_account: str) -> dict[str, Any]:
        timestamp = now_iso()
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                INSERT INTO ai_provider_keys(
                    provider_id, secret_account, label, enabled, created_at, updated_at
                ) VALUES (?, ?, ?, 1, ?, ?)
                """,
                (provider_id, secret_account, label, timestamp, timestamp),
            )
            row = connection.execute(
                "SELECT * FROM ai_provider_keys WHERE id=?", (cursor.lastrowid,)
            ).fetchone()
        return dict(row)

    def get_key(self, provider_id: int, key_id: int) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM ai_provider_keys WHERE id=? AND provider_id=?", (key_id, provider_id)
            ).fetchone()
        return dict(row) if row is not None else None

    def set_key_enabled(self, provider_id: int, key_id: int, enabled: bool) -> None:
        with self.database.connect() as connection:
            connection.execute(
                "UPDATE ai_provider_keys SET enabled=?, updated_at=? WHERE id=? AND provider_id=?",
                (int(enabled), now_iso(), key_id, provider_id),
            )

    def delete_key(self, provider_id: int, key_id: int) -> None:
        with self.database.connect() as connection:
            connection.execute(
                "DELETE FROM ai_provider_keys WHERE id=? AND provider_id=?", (key_id, provider_id)
            )
