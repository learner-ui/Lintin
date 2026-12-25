from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "audit_corrected_transcript_readability",
    SCRIPTS / "audit_corrected_transcript_readability.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_audit_output_must_stay_inside_transcript_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "data"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "audit_corrected_transcript_readability.py",
            "--transcripts",
            str(root / "transcripts"),
            "--reviews",
            str(root / "reports" / "reviews"),
            "--audits",
            str(root / "reports" / "readability"),
            "--database",
            str(tmp_path / "library.sqlite3"),
            "--start",
            "1",
            "--end",
            "1",
            "--output",
            str(tmp_path / "outside" / "summary.json"),
        ],
    )

    with pytest.raises(ValueError, match="audit output must stay inside"):
        MODULE.main()
