import subprocess
from types import SimpleNamespace

import pytest

from scripts.deployment.backup_beta import quiesced_services


@pytest.mark.parametrize("failure", [False, True])
def test_writable_snapshot_stops_and_restores_services_on_success_or_failure(monkeypatch, failure):
    calls = []

    def run(args, **kwargs):
        calls.append(args)
        return SimpleNamespace(stdout="active\n")

    monkeypatch.setattr(subprocess, "run", run)
    try:
        with quiesced_services(True):
            calls.append(["snapshot"])
            if failure:
                raise OSError("snapshot failed")
    except OSError:
        assert failure
    assert calls[2:] == [
        ["systemctl", "stop", "lintin-web.service", "lintin-api.service"],
        ["snapshot"],
        ["systemctl", "start", "lintin-api.service", "lintin-web.service"],
    ]


def test_snapshot_does_not_start_a_previously_stopped_service(monkeypatch):
    calls = []

    def run(args, **kwargs):
        calls.append(args)
        return SimpleNamespace(stdout="inactive\n" if "web" in args[-1] else "active\n")

    monkeypatch.setattr(subprocess, "run", run)
    with quiesced_services(True):
        pass
    assert calls[-2:] == [
        ["systemctl", "stop", "lintin-api.service"],
        ["systemctl", "start", "lintin-api.service"],
    ]


def test_snapshot_refuses_a_service_that_is_starting(monkeypatch):
    monkeypatch.setattr(
        subprocess, "run", lambda *args, **kwargs: SimpleNamespace(stdout="activating\n")
    )
    with pytest.raises(RuntimeError), quiesced_services(True):
        pytest.fail("An unstable service cannot be snapshotted")


def test_read_only_backup_does_not_control_services(monkeypatch):
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: pytest.fail("Unexpected stop"))
    with quiesced_services(False):
        pass
