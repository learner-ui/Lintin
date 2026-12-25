from scripts.deployment import push_youtube_discovery as push


def test_push_collects_uploads_metadata_and_triggers_only_the_import_unit(tmp_path):
    calls = []
    push.push(project=tmp_path, host="server", run=lambda args, **kwargs: calls.append(args))
    assert calls[0][1:4] == ["discovery", "collect-youtube", "--out"]
    assert calls[1][-1] == f"server:{push.INBOX}"
    assert calls[2][-1] == "sudo systemctl start lintin-youtube-import.service"
    assert len(calls) == 3, "one upload and one trigger per run"


def test_launch_agent_runs_every_six_hours_without_secrets(tmp_path):
    agent = push.launch_agent(project=tmp_path, home=tmp_path)
    assert agent["StartInterval"] == 6 * 60 * 60
    assert agent["ProgramArguments"][-1].endswith("push_youtube_discovery.py")
    assert not any("key" in str(value).lower() for value in agent.values())
