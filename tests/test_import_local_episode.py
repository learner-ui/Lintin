from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location(
    "import_local_episode",
    SCRIPTS / "import_local_episode.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_local_episode_key_is_content_addressed() -> None:
    digest = "a" * 64
    assert MODULE.local_episode_key(digest) == f"local-audio:{digest}"


def test_published_at_requires_timezone() -> None:
    try:
        MODULE.parse_published_at("2026-07-30T12:00:00")
    except ValueError as error:
        assert "timezone" in str(error)
    else:
        raise AssertionError("naive datetime should fail")


def test_comma_metadata_is_trimmed_and_deduplicated() -> None:
    assert MODULE.parse_comma_list(" AI，主持人, ai,  嘉宾  ") == ["AI", "主持人", "嘉宾"]


def test_import_writes_to_the_database_named_by_the_launching_api(tmp_path, monkeypatch) -> None:
    from podcast_news_lab.db import Database
    from podcast_news_lab.schemas import AudioProbe

    audio = tmp_path / "uploads" / "talk.m4a"
    audio.parent.mkdir()
    audio.write_bytes(b"synthetic-audio")
    monkeypatch.setattr(
        MODULE,
        "probe_audio",
        lambda path: AudioProbe(path=path, duration_seconds=3.0, size_bytes=path.stat().st_size),
    )
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PNLAB_DATABASE", str(tmp_path / "server" / "app.sqlite3"))
    monkeypatch.setattr(sys, "argv", ["import_local_episode.py", str(audio), "--title", "Talk"])

    MODULE.main()

    with Database(tmp_path / "server" / "app.sqlite3").connect() as connection:
        assert connection.execute("SELECT title FROM episodes").fetchall()[0][0] == "Talk"
    assert not (tmp_path / "data").exists()
