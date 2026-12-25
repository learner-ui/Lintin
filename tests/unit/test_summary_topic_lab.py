from copy import deepcopy

import pytest

from experiments.knowledge_reference_lab.summary_topic_lab import (
    assemble_digest_sentences,
    group_sources,
    source_catalog,
    validate_digests,
    validate_partition,
)
from podcast_news_lab.prompts.registry import get_prompt
from podcast_news_lab.prompts.summary_topics import (
    SUMMARY_TOPIC_COMPOSE_V1,
    SUMMARY_TOPIC_COMPOSE_V2,
    SUMMARY_TOPIC_COMPOSE_V3,
    SUMMARY_TOPIC_COMPOSE_V4,
    SUMMARY_TOPIC_COMPOSE_V5,
    SUMMARY_TOPIC_COMPOSE_V6,
    SUMMARY_TOPIC_COMPOSE_V7,
    SUMMARY_TOPIC_COMPOSE_V8,
    SUMMARY_TOPIC_COMPOSE_V9,
    SUMMARY_TOPIC_COMPOSE_V10,
    SUMMARY_TOPIC_COMPOSE_V11,
    SUMMARY_TOPIC_COMPOSE_V12,
    SUMMARY_TOPIC_COMPOSE_V13,
    SUMMARY_TOPIC_COMPOSE_V14,
    SUMMARY_TOPIC_COMPOSE_V15,
    SUMMARY_TOPIC_DISTILL_V1,
    SUMMARY_TOPIC_DISTILL_V2,
    SUMMARY_TOPIC_SEGMENT_V1,
)


def _block(topic_id, start, end, **changes):
    return {
        "topic_id": topic_id,
        "title": "产品的用途",
        "question": "产品解决什么问题？",
        "kind": "content",
        "start": start,
        "end": end,
        "parent_topic_id": None,
        "relation": "new",
        **changes,
    }


def test_source_catalog_retains_every_character_and_decimal():
    text = "# 标题\n\n产品价格 49.9 美元，提供冲洗功能。\nNext question? Yes!"
    catalog = source_catalog(text)
    assert "".join(row["text"] for row in catalog) == text
    assert any("49.9" in row["text"] for row in catalog)
    for row in catalog:
        assert text[row["start_char"] : row["end_char"]] == row["text"]


def test_revisited_topic_keeps_discontinuous_source_without_borrowing_other_topic():
    text = "推出新品。销量下降。回到新品，其功能仍待验证。"
    catalog = source_catalog(text)
    partition = {
        "blocks": [
            _block("t1", 0, 0),
            _block("t2", 1, 1),
            _block("t1", 2, 3, relation="continuation"),
        ]
    }
    groups = group_sources(partition, catalog)
    assert [row["topic_id"] for row in groups] == ["t1", "t2"]
    assert [span["text"] for span in groups[0]["source_ranges"]] == [
        "推出新品。",
        "回到新品，其功能仍待验证。",
    ]


@pytest.mark.parametrize(
    "blocks",
    [
        [_block("t1", 1, 2)],
        [_block("t1", 0, 1)],
        [_block("t1", 0, 1), _block("t2", 1, 2)],
        [_block("t1", 0, 3)],
        [_block("t1", 0, 2, parent_topic_id="t1")],
    ],
)
def test_partition_rejects_missing_overlapping_or_invalid_source(blocks):
    with pytest.raises(ValueError):
        validate_partition({"blocks": blocks}, source_catalog("事件。原因。限定。"))


def test_noncontent_is_preserved_in_partition_but_not_distilled():
    catalog = source_catalog("欢迎收听。新品上市。欢迎订阅。")
    partition = {
        "blocks": [
            _block("n1", 0, 0, kind="noncontent", relation="noncontent"),
            _block("t1", 1, 1),
            _block("n2", 2, 2, kind="noncontent", relation="noncontent"),
        ]
    }
    assert [row["topic_id"] for row in group_sources(partition, catalog)] == ["t1"]
    assert len(partition["blocks"]) == 3


def test_digest_retains_identity_and_meaning_before_composition():
    output = {
        "topics": [
            {
                "topic_id": "t1",
                "core": "新品推出",
                "distinctive_detail": "可冲洗",
                "meaning": "",
                "qualifications": ["尚未普及"],
                "subtopics": [],
                "summary": "新品支持冲洗，市场尚小。",
                "importance": "main",
            }
        ]
    }
    groups = [{"topic_id": "t1"}]
    assert validate_digests(output, groups) == output
    broken = deepcopy(output)
    broken["topics"][0]["topic_id"] = "invented"
    with pytest.raises(ValueError, match="identities"):
        validate_digests(broken, groups)


@pytest.mark.parametrize(
    "definition,values",
    [
        (SUMMARY_TOPIC_SEGMENT_V1, {"source_catalog_json": "原文定位"}),
        (SUMMARY_TOPIC_DISTILL_V1, {"grouped_source_json": "分组原文"}),
        (
            SUMMARY_TOPIC_COMPOSE_V1,
            {"grouped_source_json": "分组原文", "topic_digests_json": "局部概括"},
        ),
    ],
)
def test_candidate_renders_via_registry_and_requires_complete_inputs(definition, values):
    prompt = get_prompt(definition.prompt_id, definition.version)
    rendered = prompt.render(source_meta_json="本集元数据", **values)
    assert "本集元数据" in rendered.user
    assert all(value in rendered.user for value in values.values())
    with pytest.raises(ValueError, match="missing"):
        prompt.render(source_meta_json="本集元数据")


def test_composition_revision_keeps_source_visible_without_mutating_v1():
    values = {
        "source_meta_json": "元数据",
        "grouped_source_json": "真实原文",
        "topic_digests_json": "待核对的笔记",
    }
    v1 = SUMMARY_TOPIC_COMPOSE_V1.render(**values)
    v2 = get_prompt(SUMMARY_TOPIC_COMPOSE_V2.prompt_id, SUMMARY_TOPIC_COMPOSE_V2.version).render(
        **values
    )
    assert v2.user == v1.user
    assert v2.system != v1.system
    assert "真实原文" in v2.user and "待核对的笔记" in v2.user


def test_ordered_composition_merges_topics_without_rewriting_authored_prose():
    sentences = [
        {"topic_ids": ["t1", "t2"], "text": "公司推出新品，另一品牌计划关店。"},
        {"topic_ids": ["t3"], "text": "实体唱片销量回升。"},
    ]
    groups = [{"topic_id": topic_id} for topic_id in ("t1", "t2", "t3")]
    result = assemble_digest_sentences({"sentences": sentences}, groups)
    assert result["summary"] == "公司推出新品，另一品牌计划关店。实体唱片销量回升。"
    assert result["sentences"] == sentences


@pytest.mark.parametrize("ids", [["t1"], ["t2", "t1"], ["t1", "t1"], ["t1", "new"]])
def test_ordered_composition_rejects_missing_or_moved_topic_ids(ids):
    with pytest.raises(ValueError, match="missing, duplicated or reordered"):
        assemble_digest_sentences(
            {"sentences": [{"topic_ids": ids, "text": "独立消息概括。"}]},
            [{"topic_id": "t1"}, {"topic_id": "t2"}],
        )


def test_ordered_composition_prompt_preserves_sources_and_has_own_schema():
    prompt = get_prompt(SUMMARY_TOPIC_COMPOSE_V3.prompt_id, SUMMARY_TOPIC_COMPOSE_V3.version)
    result = prompt.render(
        source_meta_json="资讯节目", grouped_source_json="完整原文", topic_digests_json="局部理解"
    )
    assert "完整原文" in result.user and "局部理解" in result.user
    assert prompt.output_schema == "episode-summary-ordered-sentences-v1"


def test_isolated_brief_prompt_takes_one_source_without_other_topic_notes():
    prompt = get_prompt(SUMMARY_TOPIC_DISTILL_V2.prompt_id, SUMMARY_TOPIC_DISTILL_V2.version)
    request = prompt.render(source_meta_json="元数据", topic_source_json="当前新闻全部原文")
    assert "当前新闻全部原文" in request.user
    with pytest.raises(ValueError, match="unexpected"):
        prompt.render(
            source_meta_json="元数据", topic_source_json="当前原文", grouped_source_json="其他新闻"
        )


@pytest.mark.parametrize(
    "definition",
    [
        SUMMARY_TOPIC_COMPOSE_V4,
        SUMMARY_TOPIC_COMPOSE_V5,
        SUMMARY_TOPIC_COMPOSE_V6,
        SUMMARY_TOPIC_COMPOSE_V7,
        SUMMARY_TOPIC_COMPOSE_V8,
        SUMMARY_TOPIC_COMPOSE_V9,
        SUMMARY_TOPIC_COMPOSE_V10,
        SUMMARY_TOPIC_COMPOSE_V11,
        SUMMARY_TOPIC_COMPOSE_V12,
        SUMMARY_TOPIC_COMPOSE_V13,
        SUMMARY_TOPIC_COMPOSE_V14,
        SUMMARY_TOPIC_COMPOSE_V15,
    ],
)
def test_source_editor_renders_the_frozen_draft_and_full_source(definition):
    prompt = get_prompt(definition.prompt_id, definition.version)
    request = prompt.render(
        source_meta_json="元数据", draft_summary="原草稿", grouped_source_json="各主题原文"
    )
    assert "原草稿" in request.user and "各主题原文" in request.user
    with pytest.raises(ValueError, match="missing"):
        prompt.render(source_meta_json="元数据", grouped_source_json="各主题原文")
    with pytest.raises(ValueError, match="unexpected"):
        prompt.render(
            source_meta_json="元数据", draft_summary="原草稿", grouped_source_json="各主题原文",
            reference_summary="评测材料不应进入生成",
        )


def test_feature_lead_prompt_keeps_topic_selection_separate_from_digest_coverage():
    prompt = get_prompt(
        "episode.summary.compose", "episode-summary-compose-v11-feature-lead-source-edit"
    )
    request = prompt.render(
        source_meta_json='{"summary_mode":"feature_lead"}',
        draft_summary="旧草稿",
        grouped_source_json="主题标题、问题和完整原文",
    )
    assert "feature_lead" in request.system
    assert "前段可能有多条商业或新闻速览" in request.system
    assert "默认\n全部省略" in request.system
    assert "现象/问题" in request.system
    assert "代表性证据" in request.system
    assert "案例" in request.system
    assert "整集" in request.system


def test_feature_lead_compression_prefers_mechanism_over_repeated_numbers():
    prompt = get_prompt(
        "episode.summary.compose", "episode-summary-compose-v12-feature-lead-compression"
    )
    request = prompt.render(
        source_meta_json='{"summary_mode":"feature_lead"}',
        draft_summary="旧草稿",
        grouped_source_json="主题原文",
    )
    assert "230–285 字" in request.system
    assert "多个数字若说明同一个判断" in request.system
    assert "不能删掉主要原因" in request.system


def test_feature_lead_fact_prompt_preserves_source_comparison_direction():
    prompt = get_prompt(
        "episode.summary.compose", "episode-summary-compose-v13-feature-lead-fact-preserving"
    )
    request = prompt.render(
        source_meta_json='{"summary_mode":"feature_lead"}',
        draft_summary="旧草稿",
        grouped_source_json="主题原文",
    )
    assert "沿用原文的比较方向与口径" in request.system
    assert "不要把“A约为B的\n四倍”" in request.system
    assert "反馈闭环" in request.system


def test_feature_lead_scope_prompt_keeps_comparison_context():
    prompt = get_prompt(
        "episode.summary.compose", "episode-summary-compose-v14-feature-lead-scope-preserving"
    )
    request = prompt.render(
        source_meta_json='{"summary_mode":"feature_lead"}',
        draft_summary="旧草稿",
        grouped_source_json="主题原文",
    )
    assert "地域、时间和比较对象" in request.system
    assert "不能把一个市场的比例接到整个区域" in request.system


def test_feature_lead_nested_scope_prompt_selects_one_comparison_scope():
    prompt = get_prompt(
        "episode.summary.compose", "episode-summary-compose-v15-feature-lead-nested-scope"
    )
    request = prompt.render(
        source_meta_json='{"summary_mode":"feature_lead"}',
        draft_summary="旧草稿",
        grouped_source_json="主题原文",
    )
    assert "只选与标题中心范围一致的整体比较" in request.system
    assert "必须另起分句并先明确写出该市场" in request.system
