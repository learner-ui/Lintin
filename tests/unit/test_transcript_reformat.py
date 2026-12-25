from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))

from transcript_reformat import planner  # noqa: E402
from transcript_reformat.apply import atomic_write_text  # noqa: E402
from transcript_reformat.cli import build_parser, process_episode  # noqa: E402
from transcript_reformat.detector import managed_path  # noqa: E402
from transcript_reformat.diffing import (  # noqa: E402
    assert_content_sequence_preserved,
    unified_diff,
)
from transcript_reformat.rules import VERSION_LINE, replace_version_line  # noqa: E402


def _episode_fixture(tmp_path: Path) -> tuple[Path, Path, Path]:
    transcripts = tmp_path / "transcripts"
    reviews = tmp_path / "reviews"
    audits = tmp_path / "audits"
    transcripts.mkdir()
    reviews.mkdir()
    audits.mkdir()
    (transcripts / "7.corrected.md").write_text(
        "# Fixture\n\n> 版本：旧版本\n\n## 逐字稿\n\n### 主题\n\n这是一个完整段落。\n",
        encoding="utf-8",
    )
    (transcripts / "7.raw.json").write_text('{"segments": []}\n', encoding="utf-8")
    (transcripts / "7.clean.md").write_text("protected clean\n", encoding="utf-8")
    (transcripts / "7.srt").write_text("protected srt\n", encoding="utf-8")
    (reviews / "7.review.json").write_text(
        json.dumps(
            {
                "validation": {
                    "spoken_heading_transition_coverage_complete": True,
                    "spoken_heading_text_review_complete": True,
                }
            }
        ),
        encoding="utf-8",
    )
    return transcripts, reviews, audits


def test_rules_replace_only_the_version_metadata() -> None:
    prefix = "# Fixture\n\n> 版本：旧版本\n\n> 来源：fixture"

    replaced = replace_version_line(prefix)

    assert VERSION_LINE in replaced
    assert "> 来源：fixture" in replaced
    with pytest.raises(ValueError, match="version line"):
        replace_version_line("# Fixture")


def test_diffing_accepts_formatting_and_rejects_lexical_changes() -> None:
    before_body = "主题\n\n这是一个完整段落。"
    formatted = f"{VERSION_LINE}\n\n## 逐字稿\n\n### 主题\n\n这是一个完整段落。\n"

    assert_content_sequence_preserved(before_body, formatted, episode_id=7)
    assert "--- before.corrected.md" in unified_diff(before_body, formatted)
    with pytest.raises(ValueError, match="content sequence changed"):
        assert_content_sequence_preserved(
            before_body,
            formatted.replace("完整", "改写"),
            episode_id=7,
        )


def test_managed_path_rejects_a_symlink_escape(tmp_path: Path) -> None:
    managed_root = tmp_path / "managed"
    outside = tmp_path / "outside"
    managed_root.mkdir()
    outside.mkdir()
    (managed_root / "escape").symlink_to(outside, target_is_directory=True)

    with pytest.raises(ValueError, match="escapes managed root"):
        managed_path(managed_root, "escape/published.md")


def test_atomic_write_stays_inside_root_and_cleans_temporary_file(tmp_path: Path) -> None:
    managed_root = tmp_path / "managed"
    managed_root.mkdir()
    target = managed_root / "nested" / "published.md"

    atomic_write_text(target, "published\n", managed_root=managed_root)

    assert target.read_text(encoding="utf-8") == "published\n"
    assert list(target.parent.glob("*.tmp")) == []


def test_cli_defaults_to_dry_run() -> None:
    args = build_parser().parse_args(
        [
            "--transcripts",
            "transcripts",
            "--reviews",
            "reviews",
            "--audits",
            "audits",
            "--start",
            "7",
            "--end",
            "7",
        ]
    )

    assert args.apply is False


def test_planning_is_read_only_and_apply_publishes_only_managed_outputs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transcripts, reviews, audits = _episode_fixture(tmp_path)
    corrected = transcripts / "7.corrected.md"
    before_corrected = corrected.read_text(encoding="utf-8")
    protected_before = {
        suffix: (transcripts / f"7.{suffix}").read_bytes()
        for suffix in ("raw.json", "clean.md", "srt")
    }
    monkeypatch.setattr(planner, "slice_segments", lambda parsed, raw: ([], 0.999))
    monkeypatch.setattr(
        planner,
        "render_body",
        lambda segments, headings: ("### 主题\n\n这是一个完整段落。", ["主题"]),
    )

    dry_run = process_episode(
        7,
        transcripts,
        reviews,
        audits,
        apply=False,
        from_original_backup=False,
    )

    assert dry_run["mode"] == "dry-run"
    assert corrected.read_text(encoding="utf-8") == before_corrected
    assert list(audits.iterdir()) == []

    applied = process_episode(
        7,
        transcripts,
        reviews,
        audits,
        apply=True,
        from_original_backup=False,
    )

    assert applied["mode"] == "apply"
    assert VERSION_LINE in corrected.read_text(encoding="utf-8")
    assert (audits / "before" / "7.corrected.md").read_text(encoding="utf-8") == before_corrected
    assert (audits / "7.readability-audit.json").is_file()
    review = json.loads((reviews / "7.review.json").read_text(encoding="utf-8"))
    assert review["validation"]["readability_gate_pass"] is True
    assert review["validation"]["content_sequence_preserved_during_formatting"] is True
    for suffix, payload in protected_before.items():
        assert (transcripts / f"7.{suffix}").read_bytes() == payload

    repeated = process_episode(
        7,
        transcripts,
        reviews,
        audits,
        apply=True,
        from_original_backup=False,
    )
    assert repeated["mode"] == "no-op"
    assert repeated["idempotent_no_change"] is True
