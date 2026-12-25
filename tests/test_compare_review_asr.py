from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "compare_review_asr",
    SCRIPTS / "compare_review_asr.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_comparison_output_must_stay_inside_managed_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "data"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "compare_review_asr.py",
            "--raw",
            str(root / "transcripts" / "1.raw.json"),
            "--review-asr",
            str(root / "reports" / "evidence" / "1.json"),
            "--output",
            str(tmp_path / "outside" / "comparison.json"),
        ],
    )

    with pytest.raises(ValueError, match="comparison output must stay inside"):
        MODULE.main()
