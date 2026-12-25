"""P1 pilot: briefly suspend verified project servers, then always resume them.

Explicitly invoked only; preserves processes/configuration/data. This proves HTTP
unavailability, not packet filtering, airplane mode, or complete device offline.
"""
import json
import os
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
MOBILE = ROOT / "apps/mobile"


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def identity(pid):
    return output("ps", "-p", str(pid), "-o", "lstart=,command=")


def probe(url, timeout=15):
    # Explicit loopback connection; system proxy settings must not spoof this gate.
    direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with direct.open(url, timeout=timeout) as response:
        if response.status != 200:
            raise RuntimeError(f"Unexpected status {response.status}")
        return response.status


def main():
    if sys.argv[1:] != ["--public-rss"]:
        raise SystemExit("Use --public-rss to authorize the installed-app public-media test")
    stamp = time.strftime("%Y%m%dT%H%M%S")
    artifact = ROOT / "experiments/ui-reference-lab/artifacts" / f"{stamp}-mac-independence"
    artifact.mkdir(parents=True)
    servers = []
    for port, cwd, route, marker in [
        (3000, ROOT / "web", "/dashboard/episodes", "next-server"),
        (8877, ROOT, "/api/health", "pnlab serve-web"),
    ]:
        pids = set(output("lsof", "-ti", f"TCP:{port}", "-sTCP:LISTEN").splitlines())
        if len(pids) != 1:
            raise RuntimeError(f"Port {port} must have exactly one owner")
        pid = int(pids.pop())
        process = identity(pid)
        actual_cwd = output("lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn")
        if marker not in process or f"n{cwd}" not in actual_cwd.splitlines():
            raise RuntimeError(f"Port {port} does not belong to the expected project service")
        url = f"http://127.0.0.1:{port}{route}"
        servers.append(dict(pid=pid, identity=process, url=url, before=probe(url)))

    # A separate process resumes on pipe EOF (parent death), normal completion,
    # or a bounded deadline. Never signal a PID that has been reused.
    watchdog_code = '''
import json,os,select,signal,subprocess,sys
servers=json.loads(sys.argv[1])
select.select([sys.stdin], [], [], 420)
for server in servers:
    now=subprocess.run(['ps','-p',str(server['pid']),'-o','lstart=,command='],capture_output=True,text=True)
    if now.stdout.strip()==server['identity']:
        try:
            os.kill(server['pid'],signal.SIGCONT)
        except ProcessLookupError:
            pass
'''
    watchdog = subprocess.Popen(
        [sys.executable, "-c", watchdog_code, json.dumps(servers)], stdin=subprocess.PIPE
    )
    report = {"servers": servers, "scope": "HTTP service unavailability; not device offline"}
    def interrupted(_signum, _frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupted)
    try:
        for server in servers:
            if identity(server["pid"]) != server["identity"]:
                raise RuntimeError("Service changed during preflight")
            os.kill(server["pid"], signal.SIGSTOP)
        for server in servers:
            try:
                probe(server["url"], timeout=3)
            except TimeoutError:
                server["suspendedProbe"] = "timeout"
            else:
                raise RuntimeError("Suspended service still answered HTTP")
        print(f"Verified both services unavailable; evidence: {artifact}", flush=True)
        with (artifact / "ui.log").open("w") as log:
            runner = subprocess.Popen(["bash", "scripts/run-pilot-ui.sh", "--public-rss",
                "-only-testing:PilotUITests/PilotUITests/testPublicRSSStreamsAndRestores"],
                cwd=MOBILE, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            try:
                report["testExitCode"] = runner.wait(timeout=330)
            finally:
                if runner.poll() is None:
                    os.killpg(runner.pid, signal.SIGTERM)
                    runner.wait(timeout=15)
    finally:
        watchdog.communicate(b"resume\n", timeout=15)
        try:
            for server in servers:
                server["sameProcessAfter"] = identity(server["pid"]) == server["identity"]
                server["after"] = probe(server["url"])
        finally:
            (artifact / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        print(f"Services resumed and HTTP checked: {artifact}", flush=True)
    if report.get("testExitCode") != 0:
        raise SystemExit("Installed-app test failed; servers have been resumed")


if __name__ == "__main__":
    main()
