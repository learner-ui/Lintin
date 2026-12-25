import pytest

from experiments.knowledge_reference_lab.takeaways_lab import (
    select_verbatim,
    validate_plan,
    validate_takeaways,
)
from podcast_news_lab.prompts.registry import get_prompt
from podcast_news_lab.prompts.takeaways import (
    TAKEAWAYS_EDIT_V1,
    TAKEAWAYS_PLAN_V1,
    TAKEAWAYS_SELECT_V3,
    TAKEAWAYS_SELECT_V5,
    TAKEAWAYS_SELECT_V8,
    TAKEAWAYS_SELECT_V9,
    TAKEAWAYS_V1,
    TAKEAWAYS_V2,
    TAKEAWAYS_V3,
    TAKEAWAYS_V4,
    TAKEAWAYS_V8,
    TAKEAWAYS_V9,
)


def test_editorial_plan_keeps_supporting_findings_without_selecting_them():
    plan = {
        "findings": [
            {
                "text": "技术领先仍需要渠道",
                "topic_ids": ["t1", "t2"],
                "role": "core",
                "reason": "两段均说明渠道瓶颈",
            },
            {
                "text": "首次推销未成功",
                "topic_ids": ["t1"],
                "role": "support",
                "reason": "上项的例子，不另占一条",
            },
        ],
        "selected": [0],
    }
    groups = [{"topic_id": "t1"}, {"topic_id": "t2"}]
    assert validate_plan(plan, groups) == plan
    plan["selected"] = [0, 0]
    with pytest.raises(ValueError, match="duplicate"):
        validate_plan(plan, groups)
    plan["selected"] = [0]
    plan["findings"][0]["topic_ids"] = ["unknown"]
    with pytest.raises(ValueError, match="Unknown"):
        validate_plan(plan, groups)


def test_plan_renders_original_source_without_reference_or_draft():
    rendered = TAKEAWAYS_PLAN_V1.render(source_meta_json="{}", grouped_source_json="完整原文")
    assert "完整原文" in rendered.user
    with pytest.raises(ValueError, match="unexpected"):
        TAKEAWAYS_PLAN_V1.render(
            source_meta_json="{}", grouped_source_json="原文", reference="Podwise答案"
        )


def test_inventory_can_retain_many_findings_without_a_selection_budget():
    inventory = {
        "findings": [
            {"text": f"不同认识{i}", "topic_ids": ["t1"], "role": "core", "reason": "独立机制"}
            for i in range(14)
        ]
    }
    assert validate_plan(inventory, [{"topic_id": "t1"}], inventory_only=True) == inventory
    with pytest.raises(ValueError):
        validate_plan(inventory, [{"topic_id": "t1"}])
    inventory["findings"][0]["reason"] = ""
    with pytest.raises(ValueError, match="rationale"):
        validate_plan(inventory, [{"topic_id": "t1"}], inventory_only=True)


def test_editor_renders_full_source_and_draft_without_reference_answers():
    prompt = get_prompt(TAKEAWAYS_EDIT_V1.prompt_id, TAKEAWAYS_EDIT_V1.version)
    rendered = prompt.render(grouped_source_json="原文可能改善", draft_json="草稿必然改善")
    assert "原文可能改善" in rendered.user
    assert "草稿必然改善" in rendered.user
    with pytest.raises(ValueError, match="missing"):
        prompt.render(draft_json="没有原文的草稿")


def test_global_selection_preserves_local_text_and_order():
    candidates = [
        {"text": "原句有可能性。", "topic_ids": ["t1"]},
        {"text": "另一句保留部分。", "topic_ids": ["t2"]},
    ]
    selected = select_verbatim({"selected": [1, 0]}, candidates)
    assert selected["takeaways"] == [candidates[1], candidates[0]]
    for invalid in ([0, 0], [2], [-1], [True], []):
        with pytest.raises(ValueError):
            select_verbatim({"selected": invalid}, candidates)


def test_selection_requires_episode_context_without_reference_input():
    prompt = get_prompt(TAKEAWAYS_SELECT_V3.prompt_id, TAKEAWAYS_SELECT_V3.version)
    rendered = prompt.render(
        source_meta_json='{"title":"节目中心问题"}',
        grouped_source_json="完整来源",
        candidates_json="候选原句",
    )
    assert "节目中心问题" in rendered.user
    assert "完整来源" in rendered.user
    with pytest.raises(ValueError, match="missing"):
        prompt.render(grouped_source_json="完整来源", candidates_json="候选原句")


def test_synthesis_allows_cross_topic_insight_with_original_sources():
    request = TAKEAWAYS_SELECT_V5.render(
        source_meta_json='{"title":"市场选择"}',
        grouped_source_json="原文一：技术领先。原文二：渠道不足导致失利。",
        candidates_json="局部观点",
    )
    assert "原文二：渠道不足导致失利。" in request.user
    result = {"takeaways": [{"text": "技术领先仍需渠道支持。", "topic_ids": ["t1", "t2"]}]}
    assert validate_takeaways(result, [{"topic_id": "t1"}, {"topic_id": "t2"}]) == result


def test_question_selection_partitions_candidates_and_preserves_text():
    candidates = [{"text": f"原句{i}", "topic_ids": ["t1"]} for i in range(3)]
    groups = [
        {"question": "机制", "kind": "main", "candidate_indices": [0, 2], "selected_indices": [2]},
        {
            "question": "背景",
            "kind": "background",
            "candidate_indices": [1],
            "selected_indices": [],
        },
    ]
    result = select_verbatim({"groups": groups}, candidates, question_groups=True)
    assert result["takeaways"] == [candidates[2]]
    assert result["groups"] == groups


@pytest.mark.parametrize(
    "members, choices, kind",
    [
        ([0], [0], "main"),
        ([0, 0], [0], "main"),
        ([0, 1], [], "main"),
        ([0, 1], [0], "background"),
        ([0, 1], [2], "main"),
        ([0, 1], [0, 0], "main"),
    ],
)
def test_question_selection_rejects_missing_duplicate_or_misclassified_members(
    members, choices, kind
):
    candidates = [{"text": str(i), "topic_ids": ["t1"]} for i in range(2)]
    groups = [
        {
            "question": "问题",
            "kind": kind,
            "candidate_indices": members,
            "selected_indices": choices,
        }
    ]
    with pytest.raises(ValueError):
        select_verbatim({"groups": groups}, candidates, question_groups=True)


@pytest.mark.parametrize(
    "definition",
    [TAKEAWAYS_V1, TAKEAWAYS_V2, TAKEAWAYS_V3, TAKEAWAYS_V4, TAKEAWAYS_V8, TAKEAWAYS_V9],
)
def test_takeaways_render_retains_original_source_and_rejects_reference_input(definition):
    prompt = get_prompt(definition.prompt_id, definition.version)
    source = "原文：计划推出，仍需批准。\n下一段没有删减。"
    rendered = prompt.render(source_meta_json="{}", grouped_source_json=source)
    assert source in rendered.user
    with pytest.raises(ValueError, match="unexpected"):
        prompt.render(source_meta_json="{}", grouped_source_json=source, reference="答案")


def test_takeaways_allows_selection_and_multiple_insights_per_topic():
    groups = [{"topic_id": "t1"}, {"topic_id": "t2"}]
    output = {
        "takeaways": [
            {"text": "同一主题的一个观点", "topic_ids": ["t1"]},
            {"text": "同一主题的另一机制", "topic_ids": ["t1"]},
        ]
    }
    assert validate_takeaways(output, groups) == output


@pytest.mark.parametrize("definition", [TAKEAWAYS_SELECT_V8, TAKEAWAYS_SELECT_V9])
def test_candidate_only_selection_rejects_full_transcript_and_reference_arguments(definition):
    values = {"source_meta_json": '{"title":"节目"}', "candidates_json": "局部原句"}
    prompt = get_prompt(definition.prompt_id, definition.version)
    rendered = prompt.render(**values)
    assert "局部原句" in rendered.user
    for unexpected in ("grouped_source_json", "reference"):
        with pytest.raises(ValueError, match="unexpected"):
            prompt.render(**values, **{unexpected: "不应混入选点的材料"})


@pytest.mark.parametrize(
    "rows",
    [
        [],
        [{"text": "", "topic_ids": ["t1"]}],
        [{"text": "观点", "topic_ids": ["missing"]}],
        [{"text": "观点", "topic_ids": []}],
        [{"text": "观点", "topic_ids": ["t1"]}] * 2,
    ],
)
def test_takeaways_rejects_invalid_output(rows):
    with pytest.raises(ValueError):
        validate_takeaways({"takeaways": rows}, [{"topic_id": "t1"}])


def test_evidence_prose_preserves_qualifications_and_rejects_changed_quotes():
    groups = [{"topic_id": "t1", "source_ranges": [{"text": "基本上没有任何人中途退学。"}]}]
    output = {
        "takeaways": [
            {
                "text": "学校基本没有学生中途退学。",
                "topic_ids": ["t1"],
                "source_quotes": ["基本上没有任何人中途退学。"],
            }
        ]
    }
    assert validate_takeaways(output, groups, require_quotes=True) == output
    output["takeaways"][0]["source_quotes"] = ["没有任何人中途退学！"]
    with pytest.raises(ValueError, match="verbatim"):
        validate_takeaways(output, groups, require_quotes=True)
