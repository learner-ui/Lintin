import plistlib

from scripts.deployment.install_beta_tunnel import LABEL, agent_config, install


def test_agent_reconnects_without_exposing_public_ports_or_accepting_passwords(tmp_path):
    config = agent_config(tmp_path)
    args = config["ProgramArguments"]
    assert args[0] == "/usr/bin/ssh" and args[-1] == "lintin.example.org"
    assert "-N" in args and "-T" in args and "-f" not in args
    forwards = [args[i + 1] for i, value in enumerate(args) if value == "-L"]
    assert forwards == ["127.0.0.1:13000:127.0.0.1:3000", "127.0.0.1:13077:127.0.0.1:8877"]
    for option in (
        "BatchMode=yes",
        "StrictHostKeyChecking=yes",
        "ExitOnForwardFailure=yes",
        "ServerAliveInterval=15",
        "ServerAliveCountMax=3",
        "ControlPath=none",
        "ForwardAgent=no",
    ):
        assert option in args
    assert config["RunAtLoad"] and config["KeepAlive"]
    assert config["ThrottleInterval"] >= 30
    assert config["Umask"] == 0o077


def test_install_preserves_replaced_config_and_protects_logs(tmp_path):
    destination = tmp_path / "Library/LaunchAgents" / f"{LABEL}.plist"
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"previous config")
    installed = install(tmp_path)
    assert installed == destination
    assert plistlib.loads(installed.read_bytes()) == agent_config(tmp_path)
    backups = list(destination.parent.glob(f"{LABEL}.*.bak"))
    assert len(backups) == 1 and backups[0].read_bytes() == b"previous config"
    assert installed.stat().st_mode & 0o777 == 0o600
    for path in (tmp_path / "Library/Logs/LintinBetaTunnel").iterdir():
        assert path.stat().st_mode & 0o777 == 0o600
    install(tmp_path)
    assert len(list(destination.parent.glob(f"{LABEL}.*.bak"))) == 1
