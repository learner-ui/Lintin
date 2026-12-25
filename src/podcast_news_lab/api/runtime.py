"""Application-owned runtime resources and their lifecycle."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from podcast_news_lab.ai_provider import MacKeychainSecretStore, SecretStore
from podcast_news_lab.config import AppConfig, StorageConfig
from podcast_news_lab.db import Database
from podcast_news_lab.jobs import JobManager
from podcast_news_lab.jobs.lifecycle import recover_running_jobs


@dataclass(frozen=True)
class AppRuntime:
    """Long-lived infrastructure shared by explicitly composed domains."""

    database_path: Path
    data_root: Path
    database: Database
    processing_config: AppConfig
    jobs: JobManager
    secret_store: SecretStore
    asr_secret_store: SecretStore

    def close(self) -> None:
        self.jobs.close()


def create_runtime(
    database_path: Path,
    data_root: Path,
    *,
    project_root: Path,
    secret_store: SecretStore | None = None,
    asr_secret_store: SecretStore | None = None,
) -> AppRuntime:
    """Create migrated persistence, secrets, and bounded executors."""

    database_path = database_path.resolve()
    data_root = data_root.resolve()
    database = Database(database_path)
    database.migrate()
    recover_running_jobs(database)
    jobs = JobManager(database, data_root, project_root=project_root)
    resolved_secret_store = secret_store or MacKeychainSecretStore(
        data_root / "secrets" / "ai-provider.key"
    )
    resolved_asr_secret_store = asr_secret_store or MacKeychainSecretStore(
        data_root / "secrets" / "asr-provider.key",
        service="podcast-news-lab.asr-provider",
    )
    processing_config = AppConfig(
        storage=StorageConfig(root=data_root, database=database_path)
    )
    return AppRuntime(
        database_path=database_path,
        data_root=data_root,
        database=database,
        processing_config=processing_config,
        jobs=jobs,
        secret_store=resolved_secret_store,
        asr_secret_store=resolved_asr_secret_store,
    )
