from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
SPEC = importlib.util.spec_from_file_location(
    "review_all_episode_headings",
    SCRIPTS / "review_all_episode_headings.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_every_heading_requires_a_decision() -> None:
    source = "正文。\n\n### 标题一\n\n内容。\n\n### 标题二\n\n内容。\n"
    decisions = MODULE.indexed_decisions(
        {
            "headings": [
                {
                    "current": "标题一",
                    "action": "approve",
                    "reason": "matches audio",
                    "audio_evidence": {
                        "start_seconds": 12.0,
                        "end_seconds": 14.0,
                        "source": "raw segment and local decode",
                    },
                }
            ]
        }
    )
    try:
        MODULE.apply_decisions(source, decisions)
    except ValueError as error:
        assert "heading inventory mismatch" in str(error)
    else:
        raise AssertionError("missing heading decision should fail")


def test_approve_replace_remove_are_applied() -> None:
    source = (
        "### 保留标题\n\n正文。\n\n"
        "### 错字标题\n\n正文。\n\n"
        "### 连续正文\n\n正文。\n"
    )
    payload = {
        "headings": [
            {
                "current": "保留标题",
                "action": "approve",
                "reason": "matches audio",
                "audio_evidence": {
                    "start_seconds": 1.0,
                    "end_seconds": 2.0,
                    "source": "raw segment",
                },
            },
            {
                "current": "错字标题",
                "action": "replace",
                "resolved": "正确标题",
                "reason": "local decodes and body agree",
                "audio_evidence": {
                    "start_seconds": 3.0,
                    "end_seconds": 4.0,
                    "source": "two local decodes",
                },
            },
            {
                "current": "连续正文",
                "action": "remove",
                "reason": "not spoken as a heading",
                "audio_evidence": {
                    "start_seconds": 5.0,
                    "end_seconds": 6.0,
                    "source": "raw boundary check",
                },
            },
        ]
    }
    repaired, applied = MODULE.apply_decisions(
        source,
        MODULE.indexed_decisions(payload),
    )
    assert "### 保留标题" in repaired
    assert "### 正确标题" in repaired
    assert "### 连续正文" not in repaired
    assert [item["action"] for item in applied] == ["approve", "replace", "remove"]


def test_cli_rejects_heading_audit_output_outside_managed_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data_root = tmp_path / "data"
    transcripts = data_root / "transcripts"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "review_all_episode_headings.py",
            "--episode-id",
            "1",
            "--raw",
            str(transcripts / "1.raw.json"),
            "--corrected",
            str(transcripts / "1.corrected.md"),
            "--review",
            str(data_root / "reports" / "1.review.json"),
            "--resolutions",
            str(data_root / "reports" / "resolutions.json"),
            "--output",
            str(tmp_path / "outside.json"),
        ],
    )
    with pytest.raises(ValueError, match="heading audit output must stay inside"):
        MODULE.main()
