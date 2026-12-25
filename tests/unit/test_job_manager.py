from __future__ import annotations

import sys
import threading
from pathlib import Path

import pytest

from podcast_news_lab.accounts.actor import Actor, acting_as
from podcast_news_lab.db import Database
from podcast_news_lab.jobs import (
    FairUserProcessingExecutor,
    JobManager,
    UserProcessingConcurrencyLimitError,
)


def _manager(tmp_path: Path, *, timeout: float = 2.0) -> tuple[Database, JobManager]:
    database = Database(tmp_path / "jobs.sqlite3")
    database.migrate()
    manager = JobManager(
        database,
        tmp_path / "data",
        project_root=tmp_path,
        command_timeout_seconds=timeout,
    )
    return database, manager


def _job(database: Database, job_id: str):
    with database.connect() as connection:
        return connection.execute(
            "SELECT status, error_message, log_path FROM processing_jobs WHERE id=?",
            (job_id,),
        ).fetchone()


def test_job_manager_runs_command_and_closes_executors(tmp_path: Path) -> None:
    database, manager = _manager(tmp_path)

    job_id = manager.launch(
        kind="TEST",
        command=[sys.executable, "-c", "print('managed job')"],
    )
    manager.close(wait=True)

    row = _job(database, job_id)
    assert row["status"] == "SUCCEEDED"
    assert row["error_message"] is None
    assert Path(row["log_path"]).read_text(encoding="utf-8").strip() == "managed job"
    assert manager.closed is True


def test_job_manager_persists_submit_failure(tmp_path: Path, monkeypatch) -> None:
    database, manager = _manager(tmp_path)

    def fail_submit(*_args, **_kwargs):
        raise RuntimeError("executor rejected task")

    monkeypatch.setattr(manager.processing_executor, "submit", fail_submit)
    with pytest.raises(RuntimeError, match="executor rejected"):
        manager.launch(kind="TEST", command=None)
    manager.close(wait=True)

    with database.connect() as connection:
        row = connection.execute(
            "SELECT status, error_message FROM processing_jobs ORDER BY created_at DESC LIMIT 1"
        ).fetchone()
    assert row["status"] == "FAILED"
    assert "Could not submit background job" in row["error_message"]


def test_job_manager_times_out_subprocess_and_labels_failure(tmp_path: Path) -> None:
    database, manager = _manager(tmp_path, timeout=0.01)

    job_id = manager.launch(
        kind="TEST",
        command=[sys.executable, "-c", "import time; time.sleep(1)"],
    )
    manager.close(wait=True)

    row = _job(database, job_id)
    assert row["status"] == "FAILED"
    assert row["error_message"] == "command timed out after 0.01 seconds"


def test_job_manager_marks_queued_job_cancelled_during_shutdown(tmp_path: Path) -> None:
    database, manager = _manager(tmp_path)
    manager.launch(
        kind="TEST",
        command=[sys.executable, "-c", "import time; time.sleep(0.1)"],
    )
    queued_job_id = manager.launch(kind="TEST", command=None)

    manager.close(wait=True)

    row = _job(database, queued_job_id)
    assert row["status"] == "FAILED"
    assert row["error_message"] == "background job cancelled during application shutdown"


def test_closed_job_manager_rejects_new_jobs_before_persisting(tmp_path: Path) -> None:
    database, manager = _manager(tmp_path)
    manager.close(wait=True)

    with pytest.raises(RuntimeError, match="closed"):
        manager.launch(kind="TEST", command=None)
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 0


def test_job_manager_children_use_the_api_storage(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("PNLAB_DATABASE", str(tmp_path / "elsewhere.sqlite3"))
    database, manager = _manager(tmp_path)

    job_id = manager.launch(
        kind="TEST",
        command=[
            sys.executable,
            "-c",
            "import os; print(os.environ['PNLAB_STORAGE_ROOT']);"
            " print(os.environ['PNLAB_DATABASE'])",
        ],
    )
    manager.close(wait=True)

    row = _job(database, job_id)
    assert row["status"] == "SUCCEEDED"
    assert Path(row["log_path"]).read_text(encoding="utf-8").splitlines() == [
        str(tmp_path / "data"),
        str(tmp_path / "jobs.sqlite3"),
    ]


def test_single_user_runs_one_queues_two_and_rejects_fourth(tmp_path: Path) -> None:
    database, manager = _manager(tmp_path)
    gate1 = threading.Event()
    started1 = threading.Event()
    all_done = threading.Event()
    order: list[int] = []

    def make_hook(idx: int, wait_event: threading.Event | None = None) -> None:
        if idx == 1:
            started1.set()
        if wait_event is not None:
            wait_event.wait(timeout=2.0)
        order.append(idx)
        if idx == 3:
            all_done.set()

    with acting_as(Actor(user_id=42, hosted=True)):
        job1 = manager.launch(
            kind="PROCESS_EPISODE",
            command=None,
            after_success=lambda: make_hook(1, gate1),
        )
        assert started1.wait(timeout=1.5)
        job2 = manager.launch(
            kind="PROCESS_EPISODE",
            command=None,
            after_success=lambda: make_hook(2),
        )
        job3 = manager.launch(
            kind="PROCESS_EPISODE",
            command=None,
            after_success=lambda: make_hook(3),
        )
        counts = manager.processing_executor.user_counts(42)
        assert counts["running"] == 1
        assert counts["queued"] == 2
        assert counts["active"] == 3

        with pytest.raises(UserProcessingConcurrencyLimitError, match="最多可同时发起 3 个"):
            manager.launch(kind="PROCESS_EPISODE", command=None)

    gate1.set()
    assert all_done.wait(timeout=2.0)
    manager.close(wait=True)

    assert order == [1, 2, 3]
    for jid in (job1, job2, job3):
        assert _job(database, jid)["status"] == "SUCCEEDED"


def test_fair_executor_allows_ten_concurrent_users_and_queues_rest() -> None:
    executor = FairUserProcessingExecutor(
        max_total_running=10,
        max_user_running=1,
        max_user_active=3,
    )
    release = threading.Event()
    ten_started = threading.Event()
    active_lock = threading.Lock()
    current_running = 0
    peak_running = 0

    def task_fn(uid: int) -> int:
        nonlocal current_running, peak_running
        with active_lock:
            current_running += 1
            peak_running = max(peak_running, current_running)
            if current_running == 10:
                ten_started.set()
        release.wait(timeout=2.0)
        with active_lock:
            current_running -= 1
        return uid

    futures = []
    try:
        for uid in range(1, 13):
            with acting_as(Actor(user_id=uid, hosted=True)):
                futures.append(executor.submit(task_fn, uid))

        assert ten_started.wait(timeout=1.5)
        snap = executor.user_counts(1)
        assert snap["global_running"] == 10
        assert snap["global_queued"] == 2
    finally:
        release.set()
        executor.shutdown(wait=True)

    assert peak_running == 10
    assert [f.result() for f in futures] == list(range(1, 13))
