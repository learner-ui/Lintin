from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location(
    "single_episode_transcript_agent",
    SCRIPTS / "single_episode_transcript_agent.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_json_fingerprint_is_stable_across_key_order() -> None:
    left = {"episode": 1, "hashes": {"audio": "a", "raw": "b"}}
    right = {"hashes": {"raw": "b", "audio": "a"}, "episode": 1}
    assert MODULE.sha256_json(left) == MODULE.sha256_json(right)


def test_final_reuse_requires_every_hash(tmp_path: Path) -> None:
    final = tmp_path / "final.json"
    verification = tmp_path / "verification.json"
    hashes = {"corrected": "one", "review": "two"}
    MODULE.atomic_write_json(
        final,
        {
            "policy_version": MODULE.POLICY_VERSION,
            "gate": "PASS",
            "artifact_hashes": hashes,
        },
    )
    MODULE.atomic_write_json(verification, {"gate": "PASS"})
    assert MODULE.final_is_reusable(final, verification, hashes)
    assert not MODULE.final_is_reusable(
        final,
        verification,
        {"corrected": "changed", "review": "two"},
    )


def test_evidence_policy_version_is_enforced_when_requested(tmp_path: Path) -> None:
    evidence = tmp_path / "evidence.json"
    MODULE.atomic_write_json(
        evidence,
        {
            "audio_sha256": "audio",
            "policy_version": "old-policy",
        },
    )
    assert MODULE.evidence_is_valid(evidence, "audio")
    assert not MODULE.evidence_is_valid(
        evidence,
        "audio",
        MODULE.TARGETED_WHISPERCPP_POLICY_VERSION,
    )


def test_targeted_evidence_requires_tested_settings_and_model(tmp_path: Path) -> None:
    evidence = tmp_path / "evidence.json"
    model = tmp_path / "model.bin"
    payload = {
        "audio_sha256": "audio",
        "policy_version": MODULE.TARGETED_WHISPERCPP_POLICY_VERSION,
        "backend": "whisper.cpp",
        "model_path": str(model.resolve()),
        "settings": MODULE.TARGETED_WHISPERCPP_SETTINGS,
        "devices_used": ["metal"],
        "windows": [{"text": "有效证据"}],
    }
    MODULE.atomic_write_json(evidence, payload)
    assert MODULE.targeted_evidence_is_valid(evidence, "audio", model)

    MODULE.atomic_write_json(
        evidence,
        {
            **payload,
            "settings": {
                **MODULE.TARGETED_WHISPERCPP_SETTINGS,
                "sample_seconds": 20.0,
            },
        },
    )
    assert not MODULE.targeted_evidence_is_valid(evidence, "audio", model)


def test_targeted_evidence_requires_recorded_effective_device(tmp_path: Path) -> None:
    evidence = tmp_path / "evidence.json"
    model = tmp_path / "model.bin"
    MODULE.atomic_write_json(
        evidence,
        {
            "audio_sha256": "audio",
            "policy_version": MODULE.TARGETED_WHISPERCPP_POLICY_VERSION,
            "backend": "whisper.cpp",
            "model_path": str(model.resolve()),
            "settings": MODULE.TARGETED_WHISPERCPP_SETTINGS,
            "devices_used": [],
            "windows": [{"text": "缺少设备记录"}],
        },
    )
    assert not MODULE.targeted_evidence_is_valid(evidence, "audio", model)


def test_verified_source_artifacts_rebases_stale_database_paths_inside_root(
    tmp_path: Path,
) -> None:
    managed_root = tmp_path / "data"
    transcripts = managed_root / "transcripts"
    audio = managed_root / "audio" / "episode.mp3"
    transcripts.mkdir(parents=True)
    audio.parent.mkdir(parents=True)
    files = {
        "audio": audio,
        "transcript_raw": transcripts / "7.raw.json",
        "transcript_clean": transcripts / "7.clean.md",
        "transcript_srt": transcripts / "7.srt",
    }
    for path in files.values():
        path.write_bytes(path.name.encode("utf-8"))
    artifacts = {
        kind: {
            "status": "succeeded",
            "path": f"/old-machine/podcast-news-lab/data/{path.name}",
            "sha256": MODULE.sha256_file(path),
            "model_or_tool_version": "fixture",
        }
        for kind, path in files.items()
    }

    verified = MODULE.verified_source_artifacts(
        artifacts,
        managed_root=managed_root,
        transcripts=transcripts,
        episode_id=7,
    )

    assert {kind: item["path"] for kind, item in verified.items()} == {
        kind: str(path.resolve()) for kind, path in files.items()
    }


def test_prepare_rejects_review_task_output_outside_managed_root(
    tmp_path: Path,
) -> None:
    root = tmp_path / "data"
    args = MODULE.parser().parse_args(
        [
            "--database",
            str(tmp_path / "library.sqlite3"),
            "--transcripts",
            str(root / "transcripts"),
            "--reviews",
            str(root / "reports" / "reviews"),
            "--evidence-root",
            str(root / "reports" / "evidence"),
            "--heading-coverage",
            str(root / "reports" / "heading-coverage"),
            "--readability",
            str(root / "reports" / "readability"),
            "--agent-reports",
            str(root / "reports" / "agent"),
            "prepare",
            "--episode-id",
            "7",
            "--reuse-only",
            "--output",
            str(tmp_path / "outside" / "review-task.json"),
        ]
    )

    with pytest.raises(ValueError, match="review task output must stay inside"):
        MODULE.prepare(args)
