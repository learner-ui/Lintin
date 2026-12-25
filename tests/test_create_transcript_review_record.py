from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "create_transcript_review_record",
    SCRIPTS / "create_transcript_review_record.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_review_record_rejects_output_outside_managed_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "data"
    transcripts = root / "transcripts"
    evidence = root / "reports" / "evidence"
    corrections = root / "reports" / "corrections.json"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "create_transcript_review_record.py",
            "--episode-id",
            "1",
            "--raw",
            str(transcripts / "1.raw.json"),
            "--unprompted",
            str(evidence / "unprompted.json"),
            "--comparison",
            str(evidence / "comparison.json"),
            "--targeted-whispercpp",
            str(evidence / "targeted.json"),
            "--controlled-corrections",
            str(corrections),
            "--corrected",
            str(transcripts / "1.corrected.md"),
            "--output",
            str(tmp_path / "outside" / "review.json"),
        ],
    )

    with pytest.raises(ValueError, match="review output must stay inside"):
        MODULE.main()
