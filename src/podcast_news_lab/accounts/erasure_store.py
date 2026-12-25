"""Transactional ownership-aware account erasure and its durable file outbox."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field

from podcast_news_lab.accounts.service import AccountError, LoginCodeInvalid
from podcast_news_lab.db import Database


class AccountErasureBlocked(AccountError):
    status_code = 409


@dataclass
class ErasurePlan:
    paths: set[str]
    retained_paths: set[str]
    remove_files: list[tuple[str, str]] = field(default_factory=list)


class AccountErasureStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    @contextmanager
    def erasing(
        self, user_id: int, code_id: int, identity_hash: str, now: str
    ) -> Iterator[ErasurePlan]:
        """Hold the ownership snapshot while the service validates managed paths."""
        with self.database.transaction() as connection:
            connection.execute("BEGIN IMMEDIATE")
            user = connection.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            if user is None or user["status"] != "active":
                raise LoginCodeInvalid("账号状态已改变，请重新登录。")
            admins = connection.execute(
                "SELECT COUNT(*) FROM users WHERE role='admin' AND status='active'"
            ).fetchone()[0]
            if user_id == 1 or (user["role"] == "admin" and admins <= 1):
                raise AccountErasureBlocked("当前账号承担服务器管理职责，不能自助删除。")
            running = connection.execute(
                "SELECT 1 FROM processing_jobs WHERE user_id=? AND status IN ('PENDING','RUNNING') "
                "UNION ALL SELECT 1 FROM ai_runs WHERE user_id=? AND status='RUNNING' LIMIT 1",
                (user_id, user_id),
            ).fetchone()
            if running:
                raise AccountErasureBlocked("请等待当前处理任务结束后再删除账号。")
            code = connection.execute(
                "SELECT 1 FROM auth_login_codes "
                "WHERE id=? AND email=? AND purpose='account_delete' "
                "AND consumed_at IS NULL AND expires_at>? AND attempts<5",
                (code_id, user["email"], now),
            ).fetchone()
            if code is None:
                raise LoginCodeInvalid("验证码已使用或过期。")

            private_ids = {
                row[0]
                for row in connection.execute(
                    "SELECT own.episode_id FROM episode_private_access own WHERE own.user_id=? "
                    "AND NOT EXISTS(SELECT 1 FROM episode_private_access other "
                    "WHERE other.episode_id=own.episode_id AND other.user_id<>?)",
                    (user_id, user_id),
                )
            }
            # An administrator may be processing an exclusively private episode
            # on the owner's behalf. Its files are still in use even when the
            # job belongs to a different user.
            for episode_id in private_ids:
                running_private = connection.execute(
                    "SELECT 1 FROM processing_jobs WHERE episode_id=? "
                    "AND status IN ('PENDING','RUNNING') UNION ALL "
                    "SELECT 1 FROM ai_runs WHERE episode_id=? AND status='RUNNING' LIMIT 1",
                    (episode_id, episode_id),
                ).fetchone()
                if running_private:
                    raise AccountErasureBlocked("请等待私有内容的处理任务结束后再删除账号。")
            runs = connection.execute(
                "SELECT id,task,question,episode_id,output_path,user_id FROM ai_runs"
            ).fetchall()
            preserved_runs: list[tuple[int, str]] = []
            removed_runs: set[str] = set()
            paths: set[str] = set()
            retained: set[str] = set()
            for row in runs:
                owned = row["user_id"] == user_id or row["episode_id"] in private_ids
                shared = (
                    owned
                    and row["episode_id"] is not None
                    and row["episode_id"] not in private_ids
                    and row["question"] is None
                    and (
                        row["task"] in {"knowledge", "review", "transcript.cleanup"}
                        or str(row["task"]).startswith("episode_translation_")
                    )
                )
                if shared:
                    other = connection.execute(
                        "SELECT MIN(user_id) FROM episode_private_access "
                        "WHERE episode_id=? AND user_id<>?",
                        (row["episode_id"], user_id),
                    ).fetchone()[0]
                    # Shared private results stay with a remaining authorized owner;
                    # public results become platform-maintained, never user questions.
                    preserved_runs.append((int(other) if other else 1, row["id"]))
                if owned and not shared:
                    removed_runs.add(row["id"])
                if row["output_path"]:
                    (paths if owned and not shared else retained).add(row["output_path"])
            for row in connection.execute("SELECT episode_id,path FROM artifacts"):
                if row["path"]:
                    (paths if row["episode_id"] in private_ids else retained).add(row["path"])
            for row in connection.execute("SELECT user_id,episode_id,path FROM clips"):
                if row["path"]:
                    (
                        paths
                        if row["user_id"] == user_id or row["episode_id"] in private_ids
                        else retained
                    ).add(row["path"])
            for row in connection.execute(
                "SELECT user_id,episode_id,log_path FROM processing_jobs"
            ):
                if row["log_path"]:
                    (
                        paths
                        if row["user_id"] == user_id or row["episode_id"] in private_ids
                        else retained
                    ).add(row["log_path"])
            for row in connection.execute(
                "SELECT j.episode_id,j.asr_job_identity,r.provider_profile_id "
                "FROM processing_jobs j "
                "JOIN asr_runs r ON r.processing_job_id=j.id WHERE j.asr_job_identity IS NOT NULL"
            ):
                identity = str(row["asr_job_identity"])
                profile = row["provider_profile_id"]
                if (
                    isinstance(profile, int)
                    and profile > 0
                    and len(identity) == 64
                    and all(char in "0123456789abcdef" for char in identity)
                ):
                    checkpoint = f"asr-checkpoints/profile-{profile}/{identity}.json"
                    (paths if row["episode_id"] in private_ids else retained).add(checkpoint)
            plan = ErasurePlan(paths, retained)
            yield plan

            if user["signup_source"] == "self_signup":
                connection.execute(
                    "INSERT OR IGNORE INTO account_welcome_grants(identity_hash,granted_at) "
                    "VALUES(?,?)",
                    (identity_hash, now),
                )
            connection.executemany("UPDATE ai_runs SET user_id=? WHERE id=?", preserved_runs)
            connection.executemany(
                "DELETE FROM ai_runs WHERE id=?", [(run,) for run in removed_runs]
            )
            for episode_id in private_ids:
                connection.execute("DELETE FROM asr_runs WHERE episode_id=?", (episode_id,))
                connection.execute("DELETE FROM episodes WHERE id=?", (episode_id,))
            for table in (
                "episode_chat_history",
                "user_episode_state",
                "playback_transitions",
                "user_podcast_state",
                "podcast_list_memberships",
                "highlights",
                "clips",
                "user_lists",
                "retrieval_runs",
                "user_episode_processing_requests",
                "processing_jobs",
                "episode_private_access",
            ):
                connection.execute(f"DELETE FROM {table} WHERE user_id=?", (user_id,))  # noqa: S608
            connection.execute(
                "UPDATE public_episode_samples SET published_by=NULL,note=NULL "
                "WHERE published_by=?",
                (user_id,),
            )
            connection.execute("DELETE FROM auth_login_codes WHERE email=?", (user["email"],))
            connection.execute("DELETE FROM users WHERE id=?", (user_id,))
            connection.executemany(
                "INSERT OR IGNORE INTO account_erasure_files"
                "(path,user_id,created_at,file_identity) "
                "VALUES(?,?,?,?)",
                [(path, user_id, now, identity) for path, identity in plan.remove_files],
            )

    def pending_files(self, limit: int = 100) -> list[tuple[str, str]]:
        with self.database.connect() as connection:
            return [
                (row[0], row[1])
                for row in connection.execute(
                    "SELECT path,file_identity FROM account_erasure_files "
                    "ORDER BY created_at LIMIT ?",
                    (limit,),
                )
            ]

    def referenced(self, path: str, relative_path: str) -> bool:
        with self.database.connect() as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM artifacts WHERE path IN (?,?) "
                    "UNION ALL SELECT 1 FROM ai_runs WHERE output_path IN (?,?) "
                    "UNION ALL SELECT 1 FROM clips WHERE path IN (?,?) "
                    "UNION ALL SELECT 1 FROM processing_jobs WHERE log_path IN (?,?) LIMIT 1",
                    (path, relative_path) * 4,
                ).fetchone()
                is not None
            )

    def cleaned(self, path: str) -> None:
        with self.database.transaction() as connection:
            connection.execute("DELETE FROM account_erasure_files WHERE path=?", (path,))

    def failed(self, path: str, error: str) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE account_erasure_files SET last_error=? WHERE path=?", (error, path)
            )

    def pending_for(self, user_id: int) -> bool:
        with self.database.connect() as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM account_erasure_files WHERE user_id=? LIMIT 1", (user_id,)
                ).fetchone()
                is not None
            )
