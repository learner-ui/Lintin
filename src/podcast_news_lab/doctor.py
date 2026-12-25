from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass

from podcast_news_lab.asr.runner import backend_available
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database


@dataclass(frozen=True)
class Check:
    name: str
    ok: bool
    detail: str
    required: bool = True


def _tool_version(command: str) -> Check:
    path = shutil.which(command)
    if not path:
        return Check(command, False, "not found")
    completed = subprocess.run(
        [command, "-version"],
        capture_output=True,
        text=True,
        check=False,
    )
    first_line = (completed.stdout or completed.stderr).splitlines()[0]
    return Check(command, completed.returncode == 0, first_line)


def run_doctor(config: AppConfig) -> list[Check]:
    checks = [
        Check(
            "platform",
            sys.platform == "darwin" or sys.platform.startswith("linux"),
            platform.platform(),
        ),
        Check(
            "architecture", platform.machine() in {"arm64", "aarch64", "x86_64"}, platform.machine()
        ),
        Check(
            "python",
            (3, 11) <= sys.version_info[:2] < (3, 14),
            platform.python_version(),
        ),
        _tool_version("ffmpeg"),
        _tool_version("ffprobe"),
    ]
    try:
        Database(config.storage.database).migrate()
        checks.append(Check("sqlite", True, str(config.storage.database)))
    except Exception as exc:  # noqa: BLE001 - diagnostic aggregation
        checks.append(Check("sqlite", False, str(exc)))
    local_ok, local_detail = backend_available("mlx-whisper")
    checks.append(Check("asr:mlx-whisper", local_ok, local_detail, required=False))
    checks.append(
        Check(
            "asr:openai",
            bool(os.getenv("OPENAI_API_KEY")),
            "OPENAI_API_KEY present" if os.getenv("OPENAI_API_KEY") else "OPENAI_API_KEY absent",
            required=False,
        )
    )
    if not local_ok and not os.getenv("OPENAI_API_KEY"):
        checks.append(Check("asr:any-backend", False, "no usable ASR backend"))
    else:
        checks.append(Check("asr:any-backend", True, "at least one backend available"))
    return checks


def checks_as_dict(checks: list[Check]) -> list[dict[str, object]]:
    return [asdict(check) for check in checks]
