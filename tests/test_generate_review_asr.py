from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "generate_review_asr",
    SCRIPTS / "generate_review_asr.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_evidence_output_must_stay_inside_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "data"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "generate_review_asr.py",
            "--database",
            str(tmp_path / "library.sqlite3"),
            "--data-root",
            str(root),
            "--output-dir",
            str(tmp_path / "outside" / "evidence"),
            "--start-id",
            "1",
            "--end-id",
            "1",
        ],
    )

    with pytest.raises(ValueError, match="evidence output must stay inside"):
        MODULE.main()
