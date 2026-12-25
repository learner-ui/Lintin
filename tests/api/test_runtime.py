from __future__ import annotations

from pathlib import Path

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.api import app as app_module
from podcast_news_lab.api.runtime import create_runtime


def test_app_defaults_are_rooted_at_repository_data_directory() -> None:
    repository_root = Path(__file__).resolve().parents[2]

    assert repository_root == app_module.PROJECT_ROOT
    assert repository_root / "data" == app_module.DEFAULT_DATA_ROOT
    assert repository_root / "data" / "podcast-news-lab.sqlite3" == app_module.DEFAULT_DATABASE


def test_runtime_owns_resolved_storage_secrets_and_executor_lifecycle(tmp_path: Path) -> None:
    ai_secrets = MemorySecretStore()
    asr_secrets = MemorySecretStore()
    runtime = create_runtime(
        tmp_path / "nested" / ".." / "runtime.sqlite3",
        tmp_path / "storage" / ".." / "data",
        project_root=tmp_path,
        secret_store=ai_secrets,
        asr_secret_store=asr_secrets,
    )

    try:
        assert runtime.database_path == (tmp_path / "runtime.sqlite3").resolve()
        assert runtime.data_root == (tmp_path / "data").resolve()
        assert runtime.processing_config.storage.database == runtime.database_path
        assert runtime.processing_config.storage.root == runtime.data_root
        assert runtime.secret_store is ai_secrets
        assert runtime.asr_secret_store is asr_secrets
        assert runtime.jobs.closed is False
        with runtime.database.connect() as connection:
            assert connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='episodes'"
            ).fetchone()
    finally:
        runtime.close()

    assert runtime.jobs.closed is True
