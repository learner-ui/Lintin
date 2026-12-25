from __future__ import annotations

import runpy
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = PROJECT_ROOT / "scripts/apply_corpus_corrections.py"
MODULE = runpy.run_path(str(SCRIPT), run_name="correction_test_module")
apply_replacements = MODULE["apply_replacements"]
atomic_write_text = MODULE["_atomic_write_text"]
print_diff = MODULE["_print_diff"]


def test_apply_replacements_keeps_rule_order_and_counts() -> None:
    updated, counts = apply_replacements(
        "wrong phrase and second",
        {"wrong": "right", "second": "final"},
    )

    assert updated == "right phrase and final"
    assert counts == {"wrong -> right": 1, "second -> final": 1}


def test_atomic_write_publishes_without_leaving_partial_file(tmp_path: Path) -> None:
    target = tmp_path / "4.corrected.md"
    target.write_text("before", encoding="utf-8")

    atomic_write_text(target, "after")

    assert target.read_text(encoding="utf-8") == "after"
    assert list(tmp_path.glob("*.part")) == []


def test_diff_output_is_available_without_writing_file(tmp_path: Path, capsys) -> None:
    target = tmp_path / "4.corrected.md"
    print_diff(target, "before\n", "after\n")

    output = capsys.readouterr().out
    assert f"--- {target}" in output
    assert "-before" in output
    assert "+after" in output
