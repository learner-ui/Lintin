"""Install a per-user macOS LaunchAgent for the private Beta SSH tunnel."""

from __future__ import annotations

import argparse
import os
import plistlib
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

LABEL = "org.lintin.app-beta-tunnel"


def agent_config(home: Path) -> dict:
    logs = home / "Library/Logs/LintinBetaTunnel"
    return {
        "Label": LABEL,
        "ProgramArguments": [
            "/usr/bin/ssh",
            "-N",
            "-T",
            "-o", "BatchMode=yes",
            "-o", "StrictHostKeyChecking=yes",
            "-o", "ExitOnForwardFailure=yes",
            "-o", "ConnectTimeout=10",
            "-o", "ConnectionAttempts=1",
            "-o", "ServerAliveInterval=15",
            "-o", "ServerAliveCountMax=3",
            "-o", "ControlMaster=no",
            "-o", "ControlPath=none",
            "-o", "ForwardAgent=no",
            "-o", "ForwardX11=no",
            "-L", "127.0.0.1:13000:127.0.0.1:3000",
            "-L", "127.0.0.1:13077:127.0.0.1:8877",
            "lintin.example.org",
        ],
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 30,
        "ExitTimeOut": 10,
        "ProcessType": "Background",
        "Umask": 0o077,
        "StandardOutPath": str(logs / "stdout.log"),
        "StandardErrorPath": str(logs / "stderr.log"),
    }


def install(home: Path) -> Path:
    home = home.resolve()
    destination = home / "Library/LaunchAgents" / f"{LABEL}.plist"
    logs = home / "Library/Logs/LintinBetaTunnel"
    destination.parent.mkdir(parents=True, exist_ok=True)
    logs.mkdir(mode=0o700, parents=True, exist_ok=True)
    logs.chmod(0o700)
    for name in ("stdout.log", "stderr.log"):
        path = logs / name
        path.touch(mode=0o600, exist_ok=True)
        path.chmod(0o600)
    payload = plistlib.dumps(agent_config(home))
    if destination.exists() and destination.read_bytes() != payload:
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        backup = destination.with_suffix(f".{stamp}.bak")
        backup.write_bytes(destination.read_bytes())
        backup.chmod(0o600)
    temporary = destination.with_suffix(".plist.new")
    with temporary.open("xb") as stream:
        stream.write(payload)
    temporary.chmod(0o600)
    temporary.replace(destination)
    return destination


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="Install and start the LaunchAgent")
    args = parser.parse_args()
    if not args.install:
        print(plistlib.dumps(agent_config(Path.home())).decode())
        return
    if sys.platform != "darwin":
        parser.error("Installation requires macOS")
    path = install(Path.home())
    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    # Only this dedicated tunnel is reloaded; no other ssh or development job.
    if subprocess.run(
        ["launchctl", "print", service], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    ).returncode == 0:
        subprocess.run(["launchctl", "bootout", service], check=True)
    subprocess.run(["plutil", "-lint", str(path)], check=True)
    subprocess.run(["launchctl", "bootstrap", domain, str(path)], check=True)
    print(f"Started {LABEL}; http://127.0.0.1:13000/dashboard/episodes")


if __name__ == "__main__":
    main()
