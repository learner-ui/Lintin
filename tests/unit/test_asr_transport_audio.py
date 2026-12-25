from pathlib import Path

import pytest

from podcast_news_lab.asr import transport_audio
from podcast_news_lab.asr.transport_audio import (
    FULL_AUDIO_TRANSCODE_THRESHOLD_BYTES,
    FullAudioUploadPreparationError,
    prepare_full_audio_upload,
)
from podcast_news_lab.schemas import AudioProbe


def _probe(path: Path, *, duration: float, size: int) -> AudioProbe:
    return AudioProbe(
        path=path,
        duration_seconds=duration,
        size_bytes=size,
        format_name="fixture",
    )


def test_small_complete_audio_is_uploaded_without_transcoding(tmp_path, monkeypatch) -> None:
    source = tmp_path / "source.m4a"
    source.write_bytes(b"small-source")
    monkeypatch.setattr(
        transport_audio,
        "probe_audio",
        lambda path: _probe(path, duration=30, size=len(source.read_bytes())),
    )
    monkeypatch.setattr(
        transport_audio,
        "run_ffmpeg",
        lambda _arguments: pytest.fail("small complete audio must not be transcoded"),
    )

    with prepare_full_audio_upload(source, tmp_path / "staging") as prepared:
        assert prepared == source


def test_large_complete_audio_is_transcoded_once_and_duration_is_preserved(
    tmp_path,
    monkeypatch,
) -> None:
    source = tmp_path / "source.m4a"
    source.write_bytes(b"large-source")
    commands: list[list[str]] = []

    def fake_run(arguments: list[str]) -> None:
        commands.append(arguments)
        Path(arguments[-1]).write_bytes(b"prepared-audio")

    def fake_probe(path: Path) -> AudioProbe:
        if path == source:
            return _probe(
                path,
                duration=4696.328707,
                size=FULL_AUDIO_TRANSCODE_THRESHOLD_BYTES + 1,
            )
        return _probe(path, duration=4696.335208, size=28_320_286)

    monkeypatch.setattr(transport_audio, "run_ffmpeg", fake_run)
    monkeypatch.setattr(transport_audio, "probe_audio", fake_probe)

    with prepare_full_audio_upload(source, tmp_path / "staging") as prepared:
        assert prepared.name == "full-audio.opus"
        assert prepared.read_bytes() == b"prepared-audio"
        assert commands == [
            [
                "-i",
                str(source),
                "-map",
                "0:a:0",
                "-map_metadata",
                "-1",
                "-vn",
                "-ac",
                "1",
                "-ar",
                "24000",
                "-c:a",
                "libopus",
                "-b:a",
                "32k",
                "-vbr",
                "on",
                "-application",
                "audio",
                str(prepared),
            ]
        ]
    assert not prepared.exists()


def test_prepared_audio_must_keep_the_complete_duration(tmp_path, monkeypatch) -> None:
    source = tmp_path / "source.m4a"
    source.write_bytes(b"large-source")

    def fake_run(arguments: list[str]) -> None:
        Path(arguments[-1]).write_bytes(b"truncated-audio")

    def fake_probe(path: Path) -> AudioProbe:
        if path == source:
            return _probe(
                path,
                duration=4696.328707,
                size=FULL_AUDIO_TRANSCODE_THRESHOLD_BYTES + 1,
            )
        return _probe(path, duration=4600, size=20_000_000)

    monkeypatch.setattr(transport_audio, "run_ffmpeg", fake_run)
    monkeypatch.setattr(transport_audio, "probe_audio", fake_probe)

    with (
        pytest.raises(FullAudioUploadPreparationError, match="complete audio duration"),
        prepare_full_audio_upload(source, tmp_path / "staging"),
    ):
        pass
