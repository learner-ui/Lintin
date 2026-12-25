"""Bounded executor and subprocess lifecycle for local and hosted background jobs."""

from __future__ import annotations

import os
import subprocess
import threading
import uuid
from collections import deque
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import (
    actor_environment,
    current_user_id,
    submit_in_context,
)
from podcast_news_lab.db import Database
from podcast_news_lab.jobs.store import ProcessingJobStore

DEFAULT_COMMAND_TIMEOUT_SECONDS = 24 * 60 * 60
DEFAULT_MAX_TOTAL_PROCESSING_JOBS = 10
DEFAULT_MAX_USER_RUNNING_JOBS = 1
DEFAULT_MAX_USER_ACTIVE_JOBS = 3

METADATA_JOB_KINDS = {
    "IMPORT_PODCAST",
    "REFRESH_LIBRARY",
    "REFRESH_PODCAST_CATALOG",
}


class UserProcessingConcurrencyLimitError(ValueError):
    """Raised when a user exceeds the per-user active (running + queued) job limit."""


@dataclass
class _QueuedUserTask:
    user_id: int
    future: Future[Any]
    fn: Callable[..., Any]
    args: tuple[Any, ...]
    kwargs: dict[str, Any]


class FairUserProcessingExecutor:
    """Fair per-user scheduler over a bounded multi-user worker pool.

    Enforces:
    - ``max_total_running`` (default 10): global concurrent running tasks across all users.
    - ``max_user_running`` (default 1): concurrent running tasks for any single user.
    - ``max_user_active`` (default 3): total active (running + queued) tasks per user
      (e.g. 1 running + up to 2 queued). A 4th concurrent submission from the same user
      is rejected immediately.
    """

    def __init__(
        self,
        *,
        max_total_running: int = DEFAULT_MAX_TOTAL_PROCESSING_JOBS,
        max_user_running: int = DEFAULT_MAX_USER_RUNNING_JOBS,
        max_user_active: int = DEFAULT_MAX_USER_ACTIVE_JOBS,
        thread_name_prefix: str = "pnlab-processing-job",
    ) -> None:
        self.max_total_running = max(1, int(max_total_running))
        self.max_user_running = max(1, int(max_user_running))
        self.max_user_active = max(self.max_user_running, int(max_user_active))
        self._worker_pool = ThreadPoolExecutor(
            max_workers=self.max_total_running,
            thread_name_prefix=thread_name_prefix,
        )
        self._lock = threading.Lock()
        self._idle_cond = threading.Condition(self._lock)
        self._closed = False
        self._cancel_queued = False
        self._running_total = 0
        self._running_by_user: dict[int, int] = {}
        self._user_queues: dict[int, deque[_QueuedUserTask]] = {}
        self._ready_users: deque[int] = deque()

    def user_counts(self, user_id: int | None = None) -> dict[str, int]:
        uid = current_user_id() if user_id is None else int(user_id)
        with self._lock:
            running = self._running_by_user.get(uid, 0)
            queued = len(self._user_queues.get(uid, ()))
            total_queued = sum(len(q) for q in self._user_queues.values())
            return {
                "user_id": uid,
                "running": running,
                "queued": queued,
                "active": running + queued,
                "global_running": self._running_total,
                "global_queued": total_queued,
                "max_total_running": self.max_total_running,
                "max_user_running": self.max_user_running,
                "max_user_active": self.max_user_active,
            }

    def check_user_capacity(self, user_id: int | None = None) -> None:
        uid = current_user_id() if user_id is None else int(user_id)
        with self._lock:
            if self._closed:
                raise RuntimeError("Processing executor is shut down")
            running = self._running_by_user.get(uid, 0)
            queued = len(self._user_queues.get(uid, ()))
            if running + queued >= self.max_user_active:
                max_queued = self.max_user_active - self.max_user_running
                raise UserProcessingConcurrencyLimitError(
                    f"当前最多可同时发起 {self.max_user_active} 个单集处理任务"
                    f"（{self.max_user_running} 个处理中 + {max_queued} 个排队中），"
                    "请等待当前任务完成后再试。"
                )

    def submit(self, fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Future[Any]:
        uid = current_user_id()
        with self._lock:
            if self._closed:
                raise RuntimeError("cannot schedule new futures after shutdown")
            running = self._running_by_user.get(uid, 0)
            queue = self._user_queues.setdefault(uid, deque())
            if running + len(queue) >= self.max_user_active:
                max_queued = self.max_user_active - self.max_user_running
                raise UserProcessingConcurrencyLimitError(
                    f"当前最多可同时发起 {self.max_user_active} 个单集处理任务"
                    f"（{self.max_user_running} 个处理中 + {max_queued} 个排队中），"
                    "请等待当前任务完成后再试。"
                )
            outer_future: Future[Any] = Future()
            task = _QueuedUserTask(
                user_id=uid,
                future=outer_future,
                fn=fn,
                args=args,
                kwargs=kwargs,
            )
            queue.append(task)
            if uid not in self._ready_users:
                self._ready_users.append(uid)
            self._schedule_locked()
            return outer_future

    def _schedule_locked(self) -> None:
        if self._cancel_queued:
            return
        while self._running_total < self.max_total_running and self._ready_users:
            dispatched = False
            for _ in range(len(self._ready_users)):
                uid = self._ready_users.popleft()
                queue = self._user_queues.get(uid)
                if not queue:
                    continue
                if self._running_by_user.get(uid, 0) >= self.max_user_running:
                    self._ready_users.append(uid)
                    continue
                task = queue.popleft()
                if queue:
                    self._ready_users.append(uid)
                self._running_total += 1
                self._running_by_user[uid] = self._running_by_user.get(uid, 0) + 1
                try:
                    self._worker_pool.submit(self._execute_task, task)
                except Exception as exc:
                    self._running_total = max(0, self._running_total - 1)
                    self._running_by_user[uid] = max(0, self._running_by_user.get(uid, 1) - 1)
                    task.future.set_exception(exc)
                    raise
                dispatched = True
                if self._running_total >= self.max_total_running:
                    break
            if not dispatched:
                break

    def _execute_task(self, task: _QueuedUserTask) -> None:
        try:
            if not task.future.set_running_or_notify_cancel():
                return
            try:
                result = task.fn(*task.args, **task.kwargs)
            except BaseException as exc:  # noqa: BLE001
                task.future.set_exception(exc)
            else:
                task.future.set_result(result)
        finally:
            with self._idle_cond:
                self._running_total = max(0, self._running_total - 1)
                remaining_running = max(0, self._running_by_user.get(task.user_id, 1) - 1)
                if remaining_running == 0:
                    self._running_by_user.pop(task.user_id, None)
                else:
                    self._running_by_user[task.user_id] = remaining_running
                queue = self._user_queues.get(task.user_id)
                if queue and task.user_id not in self._ready_users:
                    self._ready_users.append(task.user_id)
                elif not queue:
                    self._user_queues.pop(task.user_id, None)
                self._schedule_locked()
                if self._running_total == 0 and not self._user_queues:
                    self._idle_cond.notify_all()

    def shutdown(self, wait: bool = True, *, cancel_futures: bool = False) -> None:
        cancelled_tasks: list[_QueuedUserTask] = []
        with self._idle_cond:
            self._closed = True
            if cancel_futures:
                self._cancel_queued = True
                for queue in self._user_queues.values():
                    while queue:
                        cancelled_tasks.append(queue.popleft())
                self._user_queues.clear()
                self._ready_users.clear()
            elif wait:
                self._idle_cond.wait_for(
                    lambda: self._running_total == 0 and not self._user_queues
                )
        for task in cancelled_tasks:
            task.future.cancel()
        self._worker_pool.shutdown(wait=wait, cancel_futures=cancel_futures)


class JobManager:
    def __init__(
        self,
        database: Database,
        data_root: Path,
        *,
        project_root: Path,
        command_timeout_seconds: float = DEFAULT_COMMAND_TIMEOUT_SECONDS,
        max_total_processing_jobs: int = DEFAULT_MAX_TOTAL_PROCESSING_JOBS,
        max_user_running_jobs: int = DEFAULT_MAX_USER_RUNNING_JOBS,
        max_user_active_jobs: int = DEFAULT_MAX_USER_ACTIVE_JOBS,
    ) -> None:
        self.data_root = data_root
        self.database_path = database.path
        self.project_root = project_root
        self.command_timeout_seconds = command_timeout_seconds
        self.store = ProcessingJobStore(database)
        self.processing_executor = FairUserProcessingExecutor(
            max_total_running=max_total_processing_jobs,
            max_user_running=max_user_running_jobs,
            max_user_active=max_user_active_jobs,
            thread_name_prefix="pnlab-processing-job",
        )
        self.metadata_executor = ThreadPoolExecutor(
            max_workers=2, thread_name_prefix="pnlab-metadata-job"
        )
        self._lifecycle_lock = threading.Lock()
        self._closed = False
        self._submitted: list[tuple[Future[None], str]] = []

    @property
    def closed(self) -> bool:
        return self._closed

    def launch(
        self,
        *,
        kind: str,
        command: list[str] | None,
        episode_id: int | None = None,
        podcast_id: int | None = None,
        after_success: Callable[[], None] | None = None,
    ) -> str:
        with self._lifecycle_lock:
            if self._closed:
                raise RuntimeError("Job manager is closed")
            is_metadata = kind in METADATA_JOB_KINDS
            can_start_immediately = False
            if not is_metadata:
                self.processing_executor.check_user_capacity()
                counts = self.processing_executor.user_counts()
                can_start_immediately = (
                    counts["running"] < counts["max_user_running"]
                    and counts["global_running"] < counts["max_total_running"]
                )
            job_id = uuid.uuid4().hex
            log_path = self.data_root / "logs" / "web-jobs" / f"{job_id}.log"
            log_path.parent.mkdir(parents=True, exist_ok=True)
            self.store.create(
                job_id=job_id,
                kind=kind,
                command=command,
                log_path=log_path,
                episode_id=episode_id,
                podcast_id=podcast_id,
            )
            executor: Any = (
                self.metadata_executor if is_metadata else self.processing_executor
            )
            started_event = threading.Event()
            try:
                future = submit_in_context(executor.submit)(
                    self._run, job_id, command, log_path, after_success, started_event
                )
                self._submitted.append((future, job_id))
            except Exception as exc:
                self.store.finish(
                    job_id,
                    status="FAILED",
                    error=f"Could not submit background job: {exc}",
                )
                raise
        if can_start_immediately and not future.cancelled():
            started_event.wait(timeout=0.05)
        return job_id

    def _run(
        self,
        job_id: str,
        command: list[str] | None,
        log_path: Path,
        after_success: Callable[[], None] | None,
        started_event: threading.Event | None = None,
    ) -> None:
        self.store.mark_running(job_id)
        if started_event is not None:
            started_event.set()
        try:
            with log_path.open("w", encoding="utf-8") as log:
                if command:
                    completed = subprocess.run(
                        command,
                        cwd=self.project_root,
                        # CLI children read storage from config; they must
                        # write into the same database the API reads from.
                        env={
                            **os.environ,
                            "PNLAB_STORAGE_ROOT": str(self.data_root),
                            "PNLAB_DATABASE": str(self.database_path),
                            **actor_environment(),
                        },
                        check=False,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                        text=True,
                        timeout=self.command_timeout_seconds,
                    )
                    if completed.returncode != 0:
                        raise RuntimeError(f"exit code {completed.returncode}")
                if after_success is not None:
                    log.write("\n[pnlab] starting post-processing\n")
                    log.flush()
                    try:
                        after_success()
                    except Exception as exc:
                        log.write(f"\n[pnlab] post-processing error: {exc}\n")
                        log.flush()
                        raise
            status = "SUCCEEDED"
            error = None
        except subprocess.TimeoutExpired:
            status = "FAILED"
            error = f"command timed out after {self.command_timeout_seconds:g} seconds"
        except Exception as exc:  # noqa: BLE001 - persist background job failures
            status = "FAILED"
            error = str(exc)
        self.store.finish(job_id, status=status, error=error)

    def close(self, *, wait: bool = False) -> None:
        with self._lifecycle_lock:
            if self._closed:
                return
            self._closed = True
            submitted = tuple(self._submitted)
        self.metadata_executor.shutdown(wait=wait, cancel_futures=True)
        self.processing_executor.shutdown(wait=wait, cancel_futures=True)
        for future, job_id in submitted:
            if future.cancelled():
                self.store.finish(
                    job_id,
                    status="FAILED",
                    error="background job cancelled during application shutdown",
                )
