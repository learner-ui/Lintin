import pytest

from podcast_news_lab.episodes.knowledge_plan_quality import (
    title_quality_flags,
    validate_editorial_plan_metadata,
    validate_editorial_plan_metadata_v16,
)
from podcast_news_lab.episodes.knowledge_planning import PlannedKnowledgeGeneration


def _ledger_outline(**overrides):
    chapter = {
        "title": "肯德基与麦当劳在非洲的扩张差异",
        "source_index": 0,
        "preview": "两个品牌在非洲的门店布局和扩张路径不同。",
        "topics": [
            {"title": "门店规模差异", "focus": "比较两者的门店数量。", "source_index": 0}
        ],
        "chapter_role": "core_question",
        "boundary_basis": "episode_start",
        "boundary_reason": "节目开头提出了贯穿全文的比较问题",
    }
    chapter.update(overrides)
    return {"outline": [chapter]}


def test_generic_only_chapter_titles_are_rejected_but_specific_prefixes_are_descriptive():
    assert title_quality_flags("全球商业与科技动态资讯")["generic_only"]
    flags = title_quality_flags("全球商业科技动态：Shein上市与华为利润变化")
    assert flags["generic_prefix"]
    assert not flags["generic_only"]
    assert title_quality_flags("商业科技动态：Shein上市与华为利润变化")["generic_prefix"]
    validate_editorial_plan_metadata(_ledger_outline())


def test_editorial_ledger_requires_a_real_boundary_reason_and_role():
    with pytest.raises(ValueError, match="chapter_role"):
        validate_editorial_plan_metadata(_ledger_outline(chapter_role="topic_shift"))
    with pytest.raises(ValueError, match="boundary_reason"):
        validate_editorial_plan_metadata(_ledger_outline(boundary_reason="下一部分"))


def test_v16_allows_substantive_insert_but_rejects_generic_prefix() -> None:
    chapter = _ledger_outline()["outline"][0]
    chapter.update(
        title="商业科技动态：具体对象与核心变化",
        chapter_role="substantive_insert",
        boundary_basis="substantive_insert",
        boundary_reason="节目中持续展开了一个独立插叙并形成新的结论",
    )
    with pytest.raises(ValueError, match="generic title"):
        validate_editorial_plan_metadata_v16({"outline": [chapter]})

    chapter["title"] = "独立插叙中的对象与核心变化"
    validate_editorial_plan_metadata_v16({"outline": [chapter]})


def test_only_the_first_chapter_can_use_episode_start():
    output = _ledger_outline()
    second = dict(output["outline"][0])
    second.update(
        title="后半段专题的供应链约束",
        source_index=2,
        boundary_basis="episode_start",
    )
    output["outline"].append(second)
    with pytest.raises(ValueError, match="Only the first"):
        validate_editorial_plan_metadata(output)


def test_v15_planner_uses_the_ledger_and_keeps_internal_fields_out_of_final_outline():
    calls = []
    anchors = [
        {"segment_id": "s1", "start_seconds": 1.0, "text": "节目提出比较问题。"},
        {"segment_id": "s2", "start_seconds": 2.0, "text": "第一方的规模情况。"},
        {"segment_id": "s3", "start_seconds": 3.0, "text": "第二方的规模情况。"},
    ]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = _ledger_outline()
            return {"run_id": "plan", "output": kwargs["output_validator"](output)}
        raise RuntimeError("stop after planner contract")

    planner = PlannedKnowledgeGeneration(
        run,
        "source transcript",
        source_evidence_v10=True,
        editorial_plan_v15=True,
    )
    with pytest.raises(RuntimeError, match="stop after planner"):
        planner(
            task="knowledge",
            episode_id=5,
            provider_id=7,
            output_validator=lambda output: output,
            citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
        )
    assert calls[0]["prompt_version"] == (
        "episode-chapter-outline-v15-editorial-decision-ledger"
    )
    assert calls[0]["output_validator"] is not None


def test_v18_planner_dispatches_narrative_arc_prompt_with_support_ranges():
    calls = []
    anchors = [
        {"segment_id": "s1", "start_seconds": 1.0, "text": "节目提出核心问题。"},
        {"segment_id": "s2", "start_seconds": 2.0, "text": "人物进入行业并开始创业。"},
        {"segment_id": "s3", "start_seconds": 3.0, "text": "创业结果形成新的阶段。"},
    ]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = _ledger_outline()
            output["outline"][0]["topics"][0]["support_source_range"] = {
                "start_source_index": 0,
                "end_source_index": 2,
            }
            return {"run_id": "plan", "output": kwargs["output_validator"](output)}
        raise RuntimeError("stop after v18 planner contract")

    planner = PlannedKnowledgeGeneration(
        run,
        "source transcript",
        source_evidence_v15=True,
        complete_source_segments=[
            {
                "id": item["segment_id"],
                "start_seconds": item["start_seconds"],
                "text": item["text"],
            }
            for item in anchors
        ],
        output_token_evidence_v6=True,
        editorial_plan_v18=True,
    )
    with pytest.raises(RuntimeError, match="stop after v18 planner"):
        planner(
            task="knowledge",
            episode_id=5,
            provider_id=7,
            output_validator=lambda output: output,
            citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
        )

    assert calls[0]["prompt_version"] == (
        "episode-chapter-outline-v18-narrative-arc-grouping"
    )
    assert "v18" in calls[0]["system"]
    assert calls[0]["output_validator"] is not None
