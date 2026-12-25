from pathlib import Path

from fastapi.testclient import TestClient

import podcast_news_lab.web_api as web_api
from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.jobs.lifecycle import recover_running_jobs
from podcast_news_lab.web_api import create_app


def test_web_api_factory_import_does_not_create_the_default_application() -> None:
    assert not hasattr(web_api, "app")


def test_fastapi_lifespan_closes_job_executors(tmp_path: Path) -> None:
    app = create_app(
        database_path=tmp_path / "lifecycle.sqlite3",
        data_root=tmp_path / "data",
        secret_store=MemorySecretStore(),
        asr_secret_store=MemorySecretStore(),
    )
    manager = app.state.job_manager

    assert manager.closed is False
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        assert manager.closed is False
    assert manager.closed is True


def test_recover_running_jobs_only_marks_running_rows_stale(tmp_path: Path) -> None:
    database = Database(tmp_path / "jobs.sqlite3")
    database.migrate()
    with database.connect() as connection:
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, kind, status, command_json, created_at, started_at
            ) VALUES ('running', 'TEST', 'RUNNING', '{}', 'created', 'started')
            """
        )
        connection.execute(
            """
            INSERT INTO processing_jobs(
                id, kind, status, command_json, created_at, finished_at
            ) VALUES ('done', 'TEST', 'SUCCEEDED', '{}', 'created', 'finished')
            """
        )

    assert recover_running_jobs(database) == 1

    with database.connect() as connection:
        rows = connection.execute(
            "SELECT id, status, finished_at FROM processing_jobs ORDER BY id"
        ).fetchall()
    assert rows[0]["status"] == "SUCCEEDED"
    assert rows[1]["status"] == "STALE"
    assert rows[1]["finished_at"]
