"""SQLite persistence for audited LLM runs."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.ai.errors import AIRunAlreadyRunning
from podcast_news_lab.db import Database, now_iso

_RESPONSES_MODES = ("responses", "responses_stream")
_CHAT_MODES = ("chat_completions", "chat_completions_stream")


def _answering_modes(configured: str) -> tuple[str, ...]:
    """A finished run records the mode that answered (``responses_stream``), not the configured
    one (``auto``); comparing the two exactly meant cleanup checkpoints were never reused on the
    hosted server and a retry paid for every packet again (2026-10-30)."""
    modes = {"responses": _RESPONSES_MODES, "chat_completions": _CHAT_MODES}.get(
        configured, _RESPONSES_MODES + _CHAT_MODES
    )
    return (configured, *modes)


class AIRunStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def start(
        self,
        *,
        run_id: str,
        task: str,
        episode_id: int | None,
        question: str | None,
        input_sha256: str,
        provider: dict[str, Any],
        prompt_version: str,
        citations: list[dict[str, Any]],
        retrieval_run_id: str | None,
        started_at: str,
    ) -> None:
        stale_before = (datetime.now(UTC) - timedelta(minutes=10)).isoformat()
        with self.database.connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                """
                UPDATE ai_runs SET status='FAILED', finished_at=?,
                    error_message='Generation lease expired before completion'
                WHERE status='RUNNING' AND started_at < ?
                """,
                (started_at, stale_before),
            )
            duplicate = connection.execute(
                """
                SELECT id FROM ai_runs
                WHERE task=? AND episode_id IS ? AND input_sha256=? AND provider_id=?
                    AND status='RUNNING'
                ORDER BY started_at DESC LIMIT 1
                """,
                (task, episode_id, input_sha256, provider["id"]),
            ).fetchone()
            if duplicate is not None:
                raise AIRunAlreadyRunning(
                    "本集相同内容正在生成，请等待当前任务完成，不要重复提交。"
                )
            connection.execute(
                """
                INSERT INTO ai_runs(
                    id, user_id, task, episode_id, question, input_sha256, provider_id,
                    provider_name, base_url, api_mode, model, reasoning_effort, prompt_version,
                    status, started_at, citations_json, retrieval_run_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?)
                """,
                (
                    run_id,
                    current_user_id(),
                    task,
                    episode_id,
                    question,
                    input_sha256,
                    provider["id"],
                    provider["provider_name"],
                    provider["base_url"],
                    provider["api_mode"],
                    provider["model"],
                    provider["reasoning_effort"],
                    prompt_version,
                    started_at,
                    json.dumps(citations, ensure_ascii=False),
                    retrieval_run_id,
                ),
            )

    def succeed(
        self,
        run_id: str,
        *,
        latency_ms: int,
        api_mode: str,
        usage: dict[str, Any],
        output: str | dict[str, Any],
        output_path: str,
    ) -> None:
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE ai_runs SET status='SUCCEEDED', finished_at=?, latency_ms=?,
                    api_mode=?, usage_json=?, output_json=?, output_path=?
                WHERE id=?
                """,
                (
                    now_iso(),
                    latency_ms,
                    api_mode,
                    json.dumps(usage, ensure_ascii=False),
                    json.dumps(output, ensure_ascii=False),
                    output_path,
                    run_id,
                ),
            )

    def fail(
        self, run_id: str, *, latency_ms: int, error: str, response_path: str | None = None
    ) -> None:
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE ai_runs SET status='FAILED', finished_at=?, latency_ms=?,
                    error_message=?, output_path=COALESCE(?, output_path) WHERE id=?
                """,
                (now_iso(), latency_ms, error[:2000], response_path, run_id),
            )

    def list(self, *, limit: int, episode_id: int | None) -> list[dict[str, Any]]:
        """The acting user's runs: questions and answers are personal (ADR 0001)."""
        where = "WHERE user_id=?" + (" AND episode_id=?" if episode_id is not None else "")
        params: tuple[Any, ...] = (
            (current_user_id(), episode_id, limit)
            if episode_id is not None
            else (current_user_id(), limit)
        )
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT id, task, episode_id, question, provider_id, provider_name, api_mode, model,
                       reasoning_effort, status, started_at, finished_at, latency_ms,
                       error_message, retrieval_run_id
                FROM ai_runs {where}
                ORDER BY started_at DESC LIMIT ?
                """,
                params,
            ).fetchall()
        return [dict(row) for row in rows]

    def get(self, run_id: str) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT id, task, episode_id, question, provider_id, provider_name,
                       api_mode, model, reasoning_effort, prompt_version, status,
                       started_at, finished_at, latency_ms, usage_json,
                       citations_json, output_json, error_message, retrieval_run_id
                FROM ai_runs
                WHERE id=? AND user_id=?
                """,
                (run_id, current_user_id()),
            ).fetchone()
        return dict(row) if row is not None else None

    def find_succeeded_by_input(
        self,
        *,
        task: str,
        episode_id: int,
        provider: dict[str, Any],
        prompt_version: str,
        system: str,
        user: str,
        limit: int = 1,
    ) -> list[dict[str, Any]]:
        """Return successful runs for an exact provider/prompt/input identity.

        Reuse decisions remain in the application service because each task has
        its own output validation. The SQL identity lookup belongs here with
        the rest of the ``ai_runs`` persistence boundary.
        """

        input_sha256 = hashlib.sha256(f"{system}\n\n{user}".encode()).hexdigest()
        modes = _answering_modes(str(provider["api_mode"]))
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT id, provider_name, model, output_json
                FROM ai_runs
                WHERE task=? AND episode_id=? AND provider_id=?
                  AND provider_name=? AND base_url=?
                  AND api_mode IN ({",".join("?" for _ in modes)}) AND reasoning_effort=?
                  AND prompt_version=? AND model=? AND input_sha256=?
                  AND status='SUCCEEDED'
                ORDER BY finished_at DESC, started_at DESC
                LIMIT ?
                """,
                (
                    task,
                    episode_id,
                    provider["id"],
                    provider["provider_name"],
                    provider["base_url"],
                    *modes,
                    provider["reasoning_effort"],
                    prompt_version,
                    provider["model"],
                    input_sha256,
                    limit,
                ),
            ).fetchall()
        return [dict(row) for row in rows]

    def podcast_images(self, episode_ids: list[int]) -> dict[int, str | None]:
        if not episode_ids:
            return {}
        placeholders = ",".join("?" for _ in episode_ids)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"""
                SELECT e.id AS episode_id, p.image_url AS podcast_image_url
                FROM episodes e
                JOIN podcasts p ON p.id=e.podcast_id
                WHERE e.id IN ({placeholders})
                """,
                episode_ids,
            ).fetchall()
        return {int(row["episode_id"]): row["podcast_image_url"] for row in rows}
