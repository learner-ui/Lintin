from __future__ import annotations

from pathlib import Path
from typing import Any

from podcast_news_lab.jobs import JobManager
from tests.api.support import seeded_client


def test_local_audio_upload_passes_user_metadata_to_import_job(tmp_path: Path, monkeypatch) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "local-upload-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/uploads",
        data={"title": "本地访谈", "description": "只保存在本机的说明"},
        files={"file": ("interview.mp3", b"not-empty", "audio/mpeg")},
    )

    assert response.status_code == 200
    assert response.json()["job_id"] == "local-upload-job"
    assert captured["kind"] == "IMPORT_LOCAL_AUDIO"
    assert captured["command"][-8:] == [
        "--title",
        "本地访谈",
        "--description",
        "只保存在本机的说明",
        "--keywords",
        "",
        "--speakers",
        "",
    ]


def test_local_audio_upload_passes_keywords_and_speakers(tmp_path: Path, monkeypatch) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "metadata-upload-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/uploads",
        data={
            "title": "访谈",
            "keywords": "AI, 播客",
            "speakers": "主持人, 嘉宾",
        },
        files={"file": ("interview.m4a", b"not-empty", "audio/mp4")},
    )

    assert response.status_code == 200
    assert captured["command"][-4:] == [
        "--keywords",
        "AI, 播客",
        "--speakers",
        "主持人, 嘉宾",
    ]


def test_local_audio_upload_rejects_empty_and_unsupported_files(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    unsupported = client.post(
        "/api/uploads",
        files={"file": ("notes.txt", b"text", "text/plain")},
    )
    empty = client.post(
        "/api/uploads",
        files={"file": ("empty.mp3", b"", "audio/mpeg")},
    )

    assert unsupported.status_code == 400
    assert unsupported.json()["detail"] == "Unsupported audio format"
    assert empty.status_code == 400
    assert empty.json()["detail"] == "Uploaded file is empty"
