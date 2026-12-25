from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "review_restored_heading_text",
    SCRIPTS / "review_restored_heading_text.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_replace_heading_uses_content_equivalence() -> None:
    source = "正文。\n\n### Deepsea V 4 高峰时段价格将会翻倍\n\n下一段。\n"
    repaired, changed = MODULE.replace_heading(
        source,
        "Deepsea V4高峰时段价格将会翻倍",
        "DeepSeek V4 高峰时段价格将会翻倍",
    )
    assert changed is True
    assert "### DeepSeek V4 高峰时段价格将会翻倍" in repaired
    assert "Deepsea" not in repaired


def test_remove_false_heading_preserves_surrounding_prose() -> None:
    source = (
        "上一句。\n\n"
        "### 可能已经超过了航空公司本身时代杂志的报道认为\n\n"
        "航空公司本身《时代》杂志的报道认为，下一句。\n"
    )
    repaired, changed = MODULE.remove_heading(
        source,
        "可能已经超过了航空公司本身时代杂志的报道认为",
    )
    assert changed is True
    assert "###" not in repaired
    assert "上一句。" in repaired
    assert "航空公司本身《时代》杂志的报道认为" in repaired


def test_duplicate_resolution_is_rejected() -> None:
    payload = {
        "approved": [
            {
                "episode_id": 1,
                "candidate_id": "candidate",
                "reason": "approved",
            }
        ],
        "replacements": [
            {
                "episode_id": 1,
                "candidate_id": "candidate",
                "resolved": "new",
                "reason": "replaced",
            }
        ],
    }
    try:
        MODULE.indexed_resolutions(payload)
    except ValueError as error:
        assert "duplicate resolution" in str(error)
    else:
        raise AssertionError("duplicate resolution should fail")


def test_cli_rejects_resolution_file_outside_managed_data_root(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "review_restored_heading_text.py",
            "--start",
            "1",
            "--end",
            "1",
            "--resolutions",
            str(tmp_path / "outside.json"),
        ],
    )
    with pytest.raises(ValueError, match="heading text resolutions must stay inside"):
        MODULE.main()
