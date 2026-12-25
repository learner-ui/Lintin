"""Collect YouTube discovery metadata on this Mac and hand it to the server (ADR 0002).

The mainland server cannot reach YouTube. This Mac runs the same search, uploads only the
metadata file to the server inbox and starts the server's import unit. ``--install`` adds a
user LaunchAgent that repeats this every six hours.
"""

from __future__ import annotations

import argparse
import os
import plistlib
import subprocess
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[2]
HOST = "lintin.example.org"
INBOX = "/srv/lintin/shared/youtube-inbox/youtube-discovery.json"
LABEL = "org.lintin.app-youtube-push"
INTERVAL_SECONDS = 6 * 60 * 60


def push(project: Path = PROJECT, host: str = HOST, run=subprocess.run) -> None:
    transfer = project / "data" / "discovery-refresh" / "youtube-transfer.json"
    run(
        [str(project / ".venv" / "bin" / "pnlab"), "discovery", "collect-youtube",
         "--out", str(transfer)],
        cwd=project, check=True,
    )  # fmt: skip
    # One upload and one trigger per run keeps well inside the server's SSH rate limit.
    run(["scp", "-q", "-o", "BatchMode=yes", str(transfer), f"{host}:{INBOX}"], check=True)
    run(
        ["ssh", "-o", "BatchMode=yes", host,
         "sudo systemctl start lintin-youtube-import.service"],
        check=True,
    )  # fmt: skip


def launch_agent(project: Path = PROJECT, home: Path | None = None) -> dict:
    home = home or Path.home()
    logs = home / "Library" / "Logs" / "LintinYouTubePush"
    return {
        "Label": LABEL,
        "ProgramArguments": [
            str(project / ".venv" / "bin" / "python"),
            str(project / "scripts" / "deployment" / "push_youtube_discovery.py"),
        ],
        "WorkingDirectory": str(project),
        "StartInterval": INTERVAL_SECONDS,
        "RunAtLoad": False,
        "ProcessType": "Background",
        "LowPriorityIO": True,
        "StandardOutPath": str(logs / "push.log"),
        "StandardErrorPath": str(logs / "push-error.log"),
    }


def install(home: Path | None = None, run=subprocess.run) -> Path:
    home = home or Path.home()
    plist = home / "Library" / "LaunchAgents" / f"{LABEL}.plist"
    (home / "Library" / "Logs" / "LintinYouTubePush").mkdir(mode=0o700, parents=True, exist_ok=True)
    plist.parent.mkdir(parents=True, exist_ok=True)
    plist.write_bytes(plistlib.dumps(launch_agent(home=home)))
    plist.chmod(0o600)
    domain = f"gui/{os.getuid()}"
    run(["launchctl", "bootout", f"{domain}/{LABEL}"], check=False)
    run(["launchctl", "bootstrap", domain, str(plist)], check=True)
    return plist


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="Install the 6-hour LaunchAgent")
    args = parser.parse_args()
    if args.install:
        print(install())
    else:
        push()


if __name__ == "__main__":
    main()
