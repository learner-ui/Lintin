"""P1-09 fault injection against one verified installed simulator app only."""
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
MOBILE = ROOT / "apps/mobile"
DEVICE = os.getenv("LINTIN_SIMULATOR_UDID", "")


def simulator(*args):
    return subprocess.check_output(["xcrun", "simctl", "spawn", DEVICE, *args], text=True)


def app_and_content():
    apps = re.findall(r"^(\d+)\s+\S+\s+UIKitApplication:app\.lintin\.mobile\[",
                      simulator("launchctl", "list"), re.M)
    if len(apps) != 1:
        raise RuntimeError("Expected exactly one Lintin application in the dedicated simulator")
    app = int(apps[0])
    domain = simulator("launchctl", "print", f"pid/{app}")
    if f"Devices/{DEVICE}/data/Containers/Bundle/Application/" not in domain:
        raise RuntimeError("App process is not from the dedicated simulator")
    pids = re.findall(r"^\s*(\d+)\s+\S+\s+com\.apple\.WebKit\.WebContent\.[\w-]+$",
                      domain, re.M)
    pids = [int(pid) for pid in pids if int(pid) > 0]
    if len(pids) != 1:
        raise RuntimeError("Expected exactly one WebContent service owned by Lintin")
    command = subprocess.check_output(["ps", "-p", str(pids[0]), "-o", "command="], text=True)
    if "/CoreSimulator/" not in command or "/WebContentExtension.appex/" not in command:
        raise RuntimeError("Refusing to signal an unverified process")
    return app, pids[0]


def stop(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=10)


def main():
    if not re.fullmatch(r"[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}", DEVICE):
        raise SystemExit("Set LINTIN_SIMULATOR_UDID to a dedicated test simulator UDID")
    if sys.argv[1:] not in ([], ["--budget"]):
        raise SystemExit("Usage: check-web-content-recovery.py [--budget]")
    budget = sys.argv[1:] == ["--budget"]
    artifact = ROOT / "experiments/ui-reference-lab/artifacts" / (
        time.strftime("%Y%m%dT%H%M%S") + "-web-content-recovery"
    )
    artifact.mkdir(parents=True)
    report = {"device": DEVICE, "injected": False, "contentPIDs": [], "budget": budget}
    with (artifact / "native.log").open("w") as native_log, (artifact / "ui.log").open("w") as ui:
        logger = subprocess.Popen(["xcrun", "simctl", "spawn", DEVICE, "log", "stream",
            "--level", "info", "--style", "compact", "--predicate",
            'subsystem == "app.lintin.mobile" AND '
            '(category == "playback" OR category == "web-recovery")'],
            stdout=native_log, stderr=subprocess.STDOUT, start_new_session=True)
        runner = None
        try:
            method = ("testRepeatedWebContentTerminationStopsAndRetries" if budget
                      else "testWebContentTerminationKeepsNativePlayback")
            runner = subprocess.Popen(["bash", "scripts/run-pilot-ui.sh", "--web-reload",
                f"-only-testing:PilotUITests/PilotUITests/{method}()"],
                cwd=MOBILE, stdout=ui, stderr=subprocess.STDOUT, start_new_session=True)
            deadline = time.monotonic() + 330
            while runner.poll() is None:
                if time.monotonic() > deadline:
                    raise TimeoutError("UI runner exceeded bounded fault-injection window")
                log = (artifact / "ui.log").read_text()
                count = len(report["contentPIDs"])
                ready = (f"PILOT_WEB_BUDGET_READY attempt={count + 1}" in log if budget
                         else count == 0 and "PILOT_WEB_RELOAD_READY position=" in log)
                if ready:
                    app, content = app_and_content()
                    if count and (app != report["appPID"] or content in report["contentPIDs"]):
                        raise RuntimeError("Expected same App and distinct content process")
                    report.update(appPID=app, oldContentPID=content, injected=True)
                    report["contentPIDs"].append(content)
                    os.kill(content, signal.SIGKILL)
                    print(f"Terminated Lintin WebContent {content}; App {app} retained", flush=True)
                time.sleep(0.5)
            report["testExitCode"] = runner.returncode
            if not report["injected"] or runner.returncode != 0:
                raise RuntimeError("Fault was not injected or UI test failed")
            marker = "PILOT_WEB_BUDGET_PASSED" if budget else "PILOT_WEB_RELOAD_PASSED"
            if marker not in (artifact / "ui.log").read_text():
                raise RuntimeError("Required behavioral assertions did not complete")
            app, content = app_and_content()
            report.update(finalAppPID=app, newContentPID=content)
            if app != report["appPID"] or content == report["oldContentPID"]:
                raise RuntimeError("Expected same App and a replaced WebContent process")
        finally:
            if runner:
                stop(runner)
            stop(logger)
            (artifact / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    logs = (artifact / "native.log").read_text()
    created = re.findall(r"Player created session=([\w-]+)", logs)
    snapshots = re.findall(r"Player snapshot session=([\w-]+) sequence=(\d+) status=(\w+)", logs)
    report.update(createdSessions=created, snapshots=snapshots)
    (artifact / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    if len(created) != 1 or len(snapshots) < 2 or any(s[0] != created[0] for s in snapshots):
        raise RuntimeError("Native logs do not prove one persistent player session")
    if budget:
        if (len(report["contentPIDs"]) != 3
                or logs.count("Web content automatic recovery\n") != 2
                or "automatic recovery budget exhausted" not in logs
                or "Web content manual recovery" not in logs):
            raise RuntimeError("Recovery budget evidence is incomplete")
    elif int(snapshots[-1][1]) <= int(snapshots[0][1]) or snapshots[-1][2] != "playing":
        raise RuntimeError("Rebuilt UI did not read a newer playing snapshot")
    print(f"PASS: replaced WebContent, same App/player session; {artifact}", flush=True)


if __name__ == "__main__":
    main()
