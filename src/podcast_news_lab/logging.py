from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


class JsonlHandler(logging.Handler):
    def __init__(self, path: Path) -> None:
        super().__init__()
        path.parent.mkdir(parents=True, exist_ok=True)
        self._path = path
        self._handle = self._open()

    def _open(self):
        return self._path.open("a", encoding="utf-8")

    def emit(self, record: logging.LogRecord) -> None:
        if self._handle.closed:
            self._handle = self._open()
            self._closed = False
        payload: dict[str, Any] = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if hasattr(record, "event"):
            payload["event"] = record.event
        if hasattr(record, "details"):
            payload["details"] = record.details
        self._handle.write(json.dumps(payload, ensure_ascii=False) + "\n")
        self._handle.flush()

    def close(self) -> None:
        if not self._handle.closed:
            self._handle.close()
        super().close()


def configure_logging(root: Path, verbose: bool = False) -> logging.Logger:
    logger = logging.getLogger("podcast_news_lab")
    logger.handlers.clear()
    logger.setLevel(logging.DEBUG if verbose else logging.INFO)
    logger.propagate = False

    console = logging.StreamHandler()
    console.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
    logger.addHandler(console)

    run_date = datetime.now(UTC).strftime("%Y-%m-%d")
    logger.addHandler(JsonlHandler(root / "logs" / f"{run_date}.jsonl"))
    return logger


def log_event(
    logger: logging.Logger,
    level: int,
    message: str,
    event: str,
    **details: Any,
) -> None:
    logger.log(level, message, extra={"event": event, "details": details})
