from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location(
    "generate_targeted_whispercpp_evidence",
    SCRIPTS / "generate_targeted_whispercpp_evidence.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_optimized_windows_keep_disagreements_and_three_samples() -> None:
    comparison = {
        "flagged_windows": [
            {
                "start_seconds": 220,
                "end_seconds": 240,
                "review_reasons": ["local_asr_disagreement"],
            },
            {
                "start_seconds": 420,
                "end_seconds": 440,
                "review_reasons": ["local_asr_disagreement"],
            },
            {
                "start_seconds": 480,
                "end_seconds": 500,
                "review_reasons": ["local_asr_disagreement"],
            },
            {
                "start_seconds": 634.056,
                "end_seconds": 644.056,
                "review_reasons": ["local_asr_disagreement"],
            },
        ]
    }
    windows = MODULE.merge_windows(
        comparison,
        duration=649.056,
        padding=MODULE.DEFAULT_PADDING_SECONDS,
        sample_seconds=MODULE.DEFAULT_SAMPLE_SECONDS,
    )
    reviewed_seconds = sum(end - start for start, end, _ in windows)
    assert reviewed_seconds == 180
    assert len(windows) == 6
    assert sum("local_asr_disagreement" in reasons for _, _, reasons in windows) == 4
    assert sum("beginning_middle_end_sample" in reasons for _, _, reasons in windows) == 3


def test_cpu_command_disables_gpu_but_metal_does_not() -> None:
    common = {
        "whisper_cli": Path("whisper-cli"),
        "model_path": Path("model.bin"),
        "wav_path": Path("window.wav"),
        "output_base": Path("out"),
        "language": "zh",
        "threads": 8,
    }
    assert "-ng" in MODULE.whisper_command(**common, device="cpu")
    assert "-ng" not in MODULE.whisper_command(**common, device="metal")


def test_auto_device_falls_back_to_cpu_once(monkeypatch, tmp_path: Path) -> None:
    output_base = tmp_path / "whisper"
    commands: list[list[str]] = []

    def fake_run(command: list[str], **_: object) -> subprocess.CompletedProcess[str]:
        commands.append(command)
        if "-ng" not in command:
            raise subprocess.CalledProcessError(139, command)
        output_base.with_suffix(".json").write_text(
            json.dumps({"transcription": []}),
            encoding="utf-8",
        )
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(MODULE.subprocess, "run", fake_run)
    _, device, fallback_reason = MODULE.run_whisper_cli(
        whisper_cli=Path("whisper-cli"),
        model_path=Path("model.bin"),
        wav_path=Path("window.wav"),
        output_base=output_base,
        language="zh",
        threads=8,
        requested_device="auto",
    )
    assert device == "cpu"
    assert fallback_reason == "CalledProcessError(returncode=139)"
    assert len(commands) == 2
    assert "-ng" not in commands[0]
    assert "-ng" in commands[1]


def test_existing_evidence_requires_policy_and_exact_settings(tmp_path: Path) -> None:
    path = tmp_path / "evidence.json"
    settings = {
        "requested_device": "auto",
        "language": "zh",
        "threads": 8,
        "padding_seconds": 5.0,
        "sample_seconds": 30.0,
    }
    path.write_text(
        json.dumps(
            {
                "policy_version": MODULE.POLICY_VERSION,
                "audio_sha256": "audio",
                "model_path": str(Path("model.bin")),
                "settings": settings,
                "windows": [{"text": "ok"}],
            }
        ),
        encoding="utf-8",
    )
    assert MODULE.valid_existing(path, "audio", Path("model.bin"), settings)
    assert not MODULE.valid_existing(
        path,
        "audio",
        Path("model.bin"),
        {**settings, "sample_seconds": 60.0},
    )


def test_targeted_evidence_output_must_stay_inside_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "data"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "generate_targeted_whispercpp_evidence.py",
            "--episode-id",
            "1",
            "--raw",
            str(root / "transcripts" / "1.raw.json"),
            "--review-asr",
            str(root / "reports" / "evidence" / "1.json"),
            "--comparison",
            str(root / "reports" / "evidence" / "comparison.json"),
            "--output",
            str(tmp_path / "outside" / "targeted.json"),
        ],
    )

    with pytest.raises(ValueError, match="targeted evidence output must stay inside"):
        MODULE.main()
