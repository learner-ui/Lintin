"""Every scheduled server task in deploy/tencent-web is installed, enabled and rolled back."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UNITS = ROOT / "deploy" / "tencent-web"
SWITCH = (ROOT / "scripts" / "deployment" / "switch_release.sh").read_text()


def test_each_timer_and_its_service_are_managed_by_the_release_switch():
    timers = sorted(path.name for path in UNITS.glob("lintin-*.timer"))
    assert "lintin-library-refresh.timer" in timers
    for timer in timers:
        service = timer.removesuffix(".timer") + ".service"
        assert (UNITS / service).is_file(), service
        assert f"Unit={service}" in (UNITS / timer).read_text()
        # Saved before the switch, installed, enabled, and disabled on rollback if new.
        lines = [line for line in SWITCH.splitlines() if timer in line]
        assert len(lines) >= (3 if timer == "lintin-backup.timer" else 4), (timer, lines)
        assert service in SWITCH, service


def test_library_refresh_never_runs_as_a_user_and_writes_only_the_data_root():
    unit = (UNITS / "lintin-library-refresh.service").read_text()
    assert "ExecStart=/srv/lintin/current/.venv/bin/pnlab refresh-library" in unit
    assert "--follower" not in unit, "the schedule refreshes every followed source"
    assert "PNLAB_ACTOR_USER_ID" not in unit
    assert "ProtectSystem=strict" in unit
    assert "ReadWritePaths=/srv/lintin/shared/beta-data" in unit


def test_fetching_services_cannot_reach_private_or_metadata_addresses():
    fetchers = ("lintin-api", "lintin-discovery", "lintin-library-refresh", "lintin-youtube-import")
    for unit in fetchers:
        text = (UNITS / f"{unit}.service").read_text()
        denied = next(line for line in text.splitlines() if line.startswith("IPAddressDeny="))
        for network in ("169.254.0.0/16", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"):
            assert network in denied, (unit, network)
    web = (UNITS / "lintin-web.service").read_text()
    assert "IPAddressDeny=any" in web and "IPAddressAllow=localhost" in web
