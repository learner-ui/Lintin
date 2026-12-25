from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "finalize_transcript_review",
    SCRIPTS / "finalize_transcript_review.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_finalize_rejects_review_path_outside_managed_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "data"
    corrected = root / "transcripts" / "1.corrected.md"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "finalize_transcript_review.py",
            "--episode-id",
            "1",
            "--corrected",
            str(corrected),
            "--review",
            str(tmp_path / "outside" / "1.review.json"),
            "--database",
            str(tmp_path / "library.sqlite3"),
        ],
    )

    with pytest.raises(ValueError, match="review must stay inside"):
        MODULE.main()
