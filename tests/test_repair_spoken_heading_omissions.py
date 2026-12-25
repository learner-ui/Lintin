from __future__ import annotations

import hashlib
import importlib.util
import json
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location(
    "repair_spoken_heading_omissions",
    SCRIPTS / "repair_spoken_heading_omissions.py",
)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_selects_gap_before_source_led_body() -> None:
    segments = [
        {
            "start_seconds": 320.64,
            "end_seconds": 325.58,
            "text": "就越需要明确的授权和人工确认",
        },
        {
            "start_seconds": 330.12,
            "end_seconds": 332.58,
            "text": "根据金融时报6月16号的报道",
        },
    ]
    candidates = MODULE.select_transition_candidates(segments)
    assert len(candidates) == 1
    assert round(candidates[0].gap_seconds, 2) == 4.54


def test_does_not_select_ordinary_short_pause() -> None:
    segments = [
        {"start_seconds": 10.0, "end_seconds": 12.0, "text": "上一句话"},
        {"start_seconds": 12.4, "end_seconds": 14.0, "text": "根据报道"},
    ]
    assert MODULE.select_transition_candidates(segments) == []


def test_extracts_only_decode_segments_inside_gap() -> None:
    candidate = MODULE.TransitionCandidate(
        segment_index=0,
        gap_start_seconds=325.58,
        gap_end_seconds=330.12,
        gap_seconds=4.54,
        previous_text="人工确认",
        next_text="根据金融时报",
    )
    window = {
        "segments": [
            {"start_seconds": 323.0, "end_seconds": 325.2, "text": "人工确认"},
            {
                "start_seconds": 325.2,
                "end_seconds": 329.7,
                "text": "OpenAI去年研发支出接近200亿美元",
            },
            {"start_seconds": 329.7, "end_seconds": 332.0, "text": "根据金融时报"},
        ]
    }
    assert (
        MODULE.text_inside_gap(window, candidate)
        == "OpenAI去年研发支出接近200亿美元"
    )


def test_discards_boundary_bleed_as_no_gap_speech() -> None:
    candidate = MODULE.TransitionCandidate(
        segment_index=0,
        gap_start_seconds=10.0,
        gap_end_seconds=12.0,
        gap_seconds=2.0,
        previous_text="上一段",
        next_text="今天的生动早咖啡就到这里",
    )
    window = {
        "segments": [
            {
                "start_seconds": 10.5,
                "end_seconds": 13.0,
                "text": "今天的生动早咖啡就到这里",
            }
        ]
    }
    assert MODULE.text_inside_gap(window, candidate) == ""


def test_two_matching_decodes_confirm_missing_heading() -> None:
    first = {"gap_text": "OpenAI去年研发支出接近200亿美元"}
    second = {"gap_text": "OpenAI去年研发支出接近200亿美元"}
    decision, heading, similarity = MODULE.classify_candidate(
        first=first,
        second=second,
        corrected_text="正文没有这个标题。",
    )
    assert decision == "confirmed_missing"
    assert heading == "OpenAI去年研发支出接近200亿美元"
    assert similarity == 1.0


def test_date_led_action_title_is_allowed() -> None:
    assert MODULE.heading_text_is_plausible("3月中国新能源车出口量创新高")


def test_continuous_prose_is_not_accepted_as_heading() -> None:
    assert not MODULE.heading_text_is_plausible(
        "可能已经超过了航空公司本身时代杂志的报道认为"
    )


def test_restored_heading_requires_second_text_review() -> None:
    results = [
        {
            "decision": "restored",
            "heading": "OpenAI去年研发支出接近200亿美元",
        }
    ]
    assert MODULE.report_gate(results) == "NEEDS_HEADING_TEXT_REVIEW"
    results[0]["heading_text_review"] = {"status": "approved"}
    assert MODULE.report_gate(results) == "PASS"


def test_insert_heading_splits_body_and_is_idempotent() -> None:
    raw_segments = [
        {
            "start_seconds": 320.64,
            "end_seconds": 325.58,
            "text": "支付的金额越大就越需要明确的授权和人工确认",
        },
        {
            "start_seconds": 330.12,
            "end_seconds": 332.58,
            "text": "根据金融时报6月16号的报道",
        },
    ]
    candidate = MODULE.select_transition_candidates(raw_segments)[0]
    source = (
        "# 测试\n\n## 逐字稿\n\n"
        "支付的金额越大，就越需要明确的授权和人工确认，"
        "根据金融时报 6 月 16 号的报道。"
    )
    repaired, changed = MODULE.insert_spoken_heading(
        source,
        raw_segments,
        candidate,
        "OpenAI 去年研发支出接近 200 亿美元",
    )
    assert changed is True
    assert (
        "人工确认。\n\n### OpenAI 去年研发支出接近 200 亿美元\n\n"
        "根据金融时报"
    ) in repaired
    repeated, changed_again = MODULE.insert_spoken_heading(
        repaired,
        raw_segments,
        candidate,
        "OpenAI 去年研发支出接近 200 亿美元",
    )
    assert changed_again is False
    assert repeated == repaired


def test_reuses_only_matching_completed_coverage(tmp_path: Path) -> None:
    corrected = tmp_path / "1.corrected.md"
    corrected.write_text("已完成", encoding="utf-8")
    digest = hashlib.sha256("已完成".encode()).hexdigest()
    coverage = tmp_path / "1.heading-coverage.json"
    coverage.write_text(
        json.dumps(
            {
                "policy_version": MODULE.POLICY_VERSION,
                "gate": "PASS",
                "mode": "apply",
                "corrected_after_sha256": digest,
                "protected_hashes_after": {"raw": "same"},
                "counts": {
                    "candidates": 1,
                    "covered_existing": 1,
                    "no_spoken_heading": 0,
                    "confirmed_missing": 0,
                    "restored": 0,
                    "unresolved": 0,
                },
            }
        ),
        encoding="utf-8",
    )
    reused = MODULE.reusable_coverage_report(
        coverage_path=coverage,
        corrected_path=corrected,
        current_protected_hashes={"raw": "same"},
    )
    assert reused is not None
    assert reused["mode"] == "reuse"


def test_rejects_audio_outside_managed_data_root(tmp_path: Path) -> None:
    data_root = tmp_path / "data"
    with pytest.raises(ValueError, match="audio must stay inside managed data root"):
        MODULE.validate_repair_paths(
            transcripts=data_root / "transcripts",
            reviews=data_root / "reports" / "transcript-reviews",
            unprompted_dir=data_root / "reports" / "evidence",
            output_dir=data_root / "reports" / "heading-coverage",
            audio_path=tmp_path / "outside" / "episode.mp3",
        )


def test_process_episode_rejects_unprompted_audio_escape_before_hashing(
    tmp_path: Path,
) -> None:
    data_root = tmp_path / "data"
    transcripts = data_root / "transcripts"
    reviews = data_root / "reports" / "transcript-reviews"
    unprompted_dir = reviews / "evidence"
    output_dir = data_root / "reports" / "heading-coverage"
    transcripts.mkdir(parents=True)
    unprompted_dir.mkdir(parents=True)
    (transcripts / "1.raw.json").write_text(
        json.dumps({"audio_duration_seconds": 12, "segments": []}),
        encoding="utf-8",
    )
    (unprompted_dir / "1.json").write_text(
        json.dumps({"audio_path": str(tmp_path / "outside.mp3")}),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="audio must stay inside managed data root"):
        MODULE.process_episode(
            episode_id=1,
            transcripts=transcripts,
            reviews=reviews,
            unprompted_dir=unprompted_dir,
            output_dir=output_dir,
            whisper_cli=tmp_path / "whisper-cli",
            ffmpeg=tmp_path / "ffmpeg",
            model=tmp_path / "model.bin",
            language="zh",
            threads=1,
            apply=False,
        )


def test_atomic_json_removes_temporary_file_after_write_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    target = tmp_path / "report.json"
    original_write_text = Path.write_text

    def fail_temporary_write(self: Path, data: str, *args, **kwargs):
        if self.suffix == ".tmp":
            raise OSError("simulated write failure")
        return original_write_text(self, data, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", fail_temporary_write)
    with pytest.raises(OSError, match="simulated write failure"):
        MODULE.atomic_write_json(target, {"gate": "PASS"})
    assert not target.with_suffix(".json.tmp").exists()


def test_publish_corrected_transcript_keeps_text_review_backup_boundary(
    tmp_path: Path,
) -> None:
    data_root = tmp_path / "data"
    corrected = data_root / "transcripts" / "1.corrected.md"
    coverage = data_root / "reports" / "heading-coverage" / "1.heading-coverage.json"
    corrected.parent.mkdir(parents=True)
    corrected.write_text("原始 corrected", encoding="utf-8")
    changed = MODULE.publish_corrected_transcript(
        corrected_path=corrected,
        coverage_path=coverage,
        episode_id=1,
        before_text="原始 corrected",
        after_text="审校后的 corrected",
        backup_dir_name="before-text-review",
        managed_root=data_root,
    )
    assert changed is True
    assert corrected.read_text(encoding="utf-8") == "审校后的 corrected"
    assert (
        coverage.parent / "before-text-review" / "1.corrected.md"
    ).read_text(encoding="utf-8") == "原始 corrected"
