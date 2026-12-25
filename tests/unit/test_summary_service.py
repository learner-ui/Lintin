from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

import pytest

from podcast_news_lab.episodes.summary_service import (
    EpisodeSummaryConflict,
    EpisodeSummaryService,
    EpisodeSummaryTooLarge,
    infer_summary_mode,
)
from podcast_news_lab.episodes.summary_topics import source_catalog
from podcast_news_lab.prompt_registry import get_prompt
from podcast_news_lab.transcript_cleanup_rules import detect_transcript_language


def _episode() -> dict[str, Any]:
    return {
        "id": 1,
        "title": "测试节目",
        "podcast_title": "测试播客",
        "podcast_author": "测试作者",
        "description": "节目说明",
        "duration_seconds": 900.0,
    }


def _plan() -> dict[str, Any]:
    return {
        "summary_mode": "daily_digest",
        "thesis": "节目包含多项有序变化",
        "units": [
            {"order": 1, "role": "lead", "point": "第一项变化", "priority": "must"},
            {"order": 2, "role": "middle", "point": "第二项变化", "priority": "must"},
            {"order": 3, "role": "closing", "point": "结尾影响", "priority": "must"},
        ],
        "omit": [],
    }


def _summary() -> str:
    return "。".join(f"第{i}项信息" + "内容" * 26 for i in range(1, 6)) + "。"


def _make_service(tmp_path: Path, calls: list[dict[str, Any]], *, max_chars=160_000):
    transcript_path = tmp_path / "1.corrected.md"
    transcript_path.write_text(
        "# 测试节目\n\n## 第一部分\n这是第一段中文逐字稿。\n\n"
        "## 第二部分\n这是第二段中文逐字稿，包含一个影响判断。\n",
        encoding="utf-8",
    )

    def run_ai(**kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        if kwargs["task"] == "summary.plan":
            return {
                "run_id": "plan-run",
                "output": _plan(),
                "provider": "fixture",
                "model": "fixture-model",
            }
        if kwargs["task"] == "summary.segment":
            catalog = source_catalog(transcript_path.read_text(encoding="utf-8"))
            return {
                "run_id": "segment-run",
                "output": {
                    "blocks": [
                        {
                            "topic_id": "t1",
                            "title": "测试主题",
                            "question": "发生了什么？",
                            "kind": "content",
                            "start": 0,
                            "end": len(catalog) - 1,
                            "parent_topic_id": None,
                            "relation": "new",
                        }
                    ]
                },
                "provider": "fixture",
                "model": "fixture-model",
            }
        return {
            "run_id": "compose-run" if kwargs["task"] == "summary.compose" else "render-run",
            "output": {"summary": _summary()},
            "provider": "fixture",
            "model": "fixture-model",
        }

    provider = {
        "id": 7,
        "provider_name": "fixture",
        "model": "fixture-model",
        "base_url": "https://provider.example/v1",
        "api_mode": "responses",
        "reasoning_effort": "default",
    }
    service = EpisodeSummaryService(
        episode_loader=lambda _episode_id: _episode(),
        corrected_path=lambda _episode_id: transcript_path,
        configured_provider=lambda _provider_id: ({}, provider, "secret"),
        get_prompt=get_prompt,
        run_ai=run_ai,
        detect_language=detect_transcript_language,
        plain_text=lambda value: value,
        source_digest=lambda path: hashlib.sha256(path.read_bytes()).hexdigest(),
        max_chars=max_chars,
    )
    return service


def test_infer_summary_mode_uses_language_duration_and_title_shape():
    assert infer_summary_mode(
        title="为什么进入新市场？",
        duration_seconds=600,
        language="zh",
        section_titles=[],
    ) == "feature_lead"
    assert infer_summary_mode(
        title="商业动态",
        duration_seconds=600,
        language="zh",
        section_titles=[],
    ) == "daily_digest"
    assert infer_summary_mode(
        title="Founder interview",
        duration_seconds=600,
        language="en",
        section_titles=[],
    ) == "english_interview"
    assert infer_summary_mode(
        title="行业历史回顾",
        duration_seconds=6000,
        language="zh",
        section_titles=["一", "二"],
    ) == "narrative_history"


def test_generate_runs_locked_plan_then_render_with_candidate_versions(tmp_path: Path):
    calls: list[dict[str, Any]] = []
    service = _make_service(tmp_path, calls)
    result = service.generate(1, provider_id=7, summary_mode="daily_digest")

    assert [call["task"] for call in calls] == ["summary.plan", "summary.render"]
    assert calls[0]["prompt_version"] == "episode-summary-plan-v6-budgeted-closing-coverage"
    assert calls[1]["prompt_version"] == "episode-summary-render-v6-budgeted-final-compression"
    assert calls[1]["citations"][0]["summary_plan_run_id"] == "plan-run"
    assert result["task"] == "summary_preview"
    assert result["summary_mode"] == "daily_digest"
    assert result["output"]["summary"] == _summary()
    assert result["summary_candidate"] is True
    assert result["summary_profile"] == "legacy_v6"


def test_generate_topic_route_runs_segment_and_mode_specific_compose(tmp_path: Path):
    calls: list[dict[str, Any]] = []
    service = _make_service(tmp_path, calls)
    result = service.generate(
        1,
        provider_id=7,
        summary_mode="daily_digest",
        summary_profile="topic_route_v1",
    )

    assert [call["task"] for call in calls] == [
        "summary.plan",
        "summary.render",
        "summary.segment",
        "summary.compose",
    ]
    assert calls[2]["prompt_version"] == "episode-summary-segment-v1-source-topics"
    assert calls[3]["prompt_version"] == (
        "episode-summary-compose-v8-soft-ranking-coverage-recheck"
    )
    assert calls[3]["citations"][0]["summary_segment_run_id"] == "segment-run"
    assert result["summary_profile"] == "topic_route_v1"
    assert result["summary_segment_run_id"] == "segment-run"
    assert result["summary_compose_run_id"] == "compose-run"
    assert result["prompt_versions"]["compose"] == (
        "episode-summary-compose-v8-soft-ranking-coverage-recheck"
    )


def test_generate_rejects_unknown_profile_before_provider_call(tmp_path: Path):
    calls: list[dict[str, Any]] = []
    service = _make_service(tmp_path, calls)
    with pytest.raises(EpisodeSummaryConflict, match="Unsupported summary profile"):
        service.generate(
            1,
            provider_id=7,
            summary_mode="daily_digest",
            summary_profile="unknown",
        )
    assert calls == []


def test_generate_rejects_summary_transcript_over_limit(tmp_path: Path):
    calls: list[dict[str, Any]] = []
    service = _make_service(tmp_path, calls, max_chars=20)
    with pytest.raises(EpisodeSummaryTooLarge, match="single-request"):
        service.generate(1, provider_id=7, summary_mode="daily_digest")
    assert calls == []
