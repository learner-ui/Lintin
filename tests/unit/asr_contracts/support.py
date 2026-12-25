from __future__ import annotations

from pathlib import Path

from podcast_news_lab.asr.contracts import ASRTranscriptionRequest

FIXTURES = Path(__file__).parents[2] / "fixtures" / "asr"


def request(tmp_path: Path, *, source_url: str | None = None) -> ASRTranscriptionRequest:
    return ASRTranscriptionRequest(
        audio_path=tmp_path / "episode.m4a",
        audio_sha256="a" * 64,
        audio_duration_seconds=12.0,
        source_url=source_url,
        language="zh",
        initial_prompt="只提供节目元数据，不改写逐字稿。",
    )
