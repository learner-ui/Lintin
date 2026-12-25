from __future__ import annotations

import os
import tomllib
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, model_validator


class PodcastConfig(BaseModel):
    url: str = "https://podcasts.apple.com/cn/podcast/example/id1573189055"
    limit: int = Field(default=100, ge=1)


class DownloadConfig(BaseModel):
    concurrency: int = Field(default=3, ge=1, le=3)
    attempts: int = Field(default=5, ge=1, le=10)
    timeout_seconds: float = Field(default=120, gt=0)
    resume: bool = True
    follow_redirects: bool = True
    minimum_free_gib: float = Field(default=5.0, ge=0)


class ASRConfig(BaseModel):
    backend: str = "auto"
    language: str = "zh"
    workers: int = Field(default=1, ge=1)
    keep_temporary_wav: bool = False
    cloud_model: str = "gpt-4o-mini-transcribe"
    local_model: str = "mlx-community/whisper-large-v3-turbo"
    timestamp_mode: str = "auto"


class AnalysisConfig(BaseModel):
    text_model_env: str = "OPENAI_TEXT_MODEL"
    use_batch: bool = True
    episode_concurrency: int = Field(default=3, ge=1)
    max_requests: int = Field(default=2000, ge=1)
    max_estimated_cost_usd: float = Field(default=25, ge=0)


class NewsConfig(BaseModel):
    lookback_hours: int = Field(default=36, ge=1)
    max_candidates: int = Field(default=100, ge=1)
    target_briefs: int = Field(default=4, ge=0)
    target_deep_dives: int = Field(default=1, ge=0)
    sources_file: str = "./sources.yaml"
    require_source_urls: bool = True
    require_primary_source_for_major_claims: bool = True
    max_model_rounds: int = Field(default=8, ge=1)


class StorageConfig(BaseModel):
    root: Path = Path("./data")
    database: Path = Path("./data/podcast-news-lab.sqlite3")


class AppConfig(BaseModel):
    podcast: PodcastConfig = PodcastConfig()
    download: DownloadConfig = DownloadConfig()
    asr: ASRConfig = ASRConfig()
    analysis: AnalysisConfig = AnalysisConfig()
    news: NewsConfig = NewsConfig()
    storage: StorageConfig = StorageConfig()
    config_path: Path | None = None

    @model_validator(mode="after")
    def resolve_paths(self) -> AppConfig:
        base = self.config_path.parent if self.config_path else Path.cwd()
        if not self.storage.root.is_absolute():
            self.storage.root = (base / self.storage.root).resolve()
        if not self.storage.database.is_absolute():
            self.storage.database = (base / self.storage.database).resolve()
        return self

    def prepare_directories(self) -> None:
        for subdir in (
            "audio",
            "transcripts",
            "episode-cards",
            "news-cache",
            "reports",
            "exports",
            "logs",
            "tmp",
        ):
            (self.storage.root / subdir).mkdir(parents=True, exist_ok=True)
        self.storage.database.parent.mkdir(parents=True, exist_ok=True)


def _load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip("\"'")
        if key:
            os.environ.setdefault(key, value)


def _env_overrides(data: dict[str, Any]) -> None:
    mapping: dict[str, tuple[str, str, type]] = {
        "PNLAB_PODCAST_URL": ("podcast", "url", str),
        "PNLAB_PODCAST_LIMIT": ("podcast", "limit", int),
        "PNLAB_DOWNLOAD_CONCURRENCY": ("download", "concurrency", int),
        "PNLAB_DOWNLOAD_ATTEMPTS": ("download", "attempts", int),
        "PNLAB_ASR_BACKEND": ("asr", "backend", str),
        "PNLAB_ASR_LANGUAGE": ("asr", "language", str),
        "PNLAB_ASR_CLOUD_MODEL": ("asr", "cloud_model", str),
        "PNLAB_ASR_LOCAL_MODEL": ("asr", "local_model", str),
        "PNLAB_STORAGE_ROOT": ("storage", "root", str),
        "PNLAB_DATABASE": ("storage", "database", str),
    }
    for env_name, (section, key, converter) in mapping.items():
        value = os.getenv(env_name)
        if value is None:
            continue
        data.setdefault(section, {})[key] = converter(value)


def load_config(config_path: Path | None = None) -> AppConfig:
    requested = config_path
    if requested is None and os.getenv("PNLAB_CONFIG"):
        requested = Path(os.environ["PNLAB_CONFIG"])
    if requested is None:
        local = Path.cwd() / "config.toml"
        requested = local if local.exists() else None

    dotenv_base = requested.parent if requested else Path.cwd()
    _load_dotenv(dotenv_base / ".env")

    raw: dict[str, Any] = {}
    if requested is not None:
        requested = requested.expanduser().resolve()
        if not requested.exists():
            raise FileNotFoundError(f"Config file does not exist: {requested}")
        with requested.open("rb") as handle:
            raw = tomllib.load(handle)
    _env_overrides(raw)
    raw["config_path"] = requested
    return AppConfig.model_validate(raw)
