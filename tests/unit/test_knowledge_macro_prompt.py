import pytest

from podcast_news_lab.prompts.registry import get_prompt


@pytest.mark.parametrize(
    "task,version,values",
    [
        ("episode.knowledge", "episode-knowledge-v32-macro-boundaries",
         {"transcript": "A source with several independent questions."}),
        ("episode.knowledge.map", "episode-knowledge-v4-map-macro-boundaries",
         {"chunk_json": '{"transcript":"A partial argument"}'}),
        ("episode.knowledge.reduce", "episode-knowledge-v4-reduce-macro-boundaries",
         {"map_outputs_json": "[]"}),
    ],
)
def test_rendered_macro_contract_replaces_ambiguous_boundaries(task, version, values):
    prompt = get_prompt(task, version)
    rendered = prompt.render(
        source_meta_json="{}", language_instructions="Use English.", **values
    )
    assert "chapter 是宏观栏目或独立中心问题" in rendered.system
    assert "明确栏目边界 > 独立中心问题转换 > 章内论证推进" in rendered.system
    assert "不能套用新闻节目的两章结构" in rendered.system
    assert "保留各段充分展开的主题和独有事实" in rendered.system
    assert "chapter 是连续叙事阶段" not in rendered.system
    assert "论证对象/阶段改变" not in rendered.system
    assert "简单内容可以直接为事实叶子" not in rendered.system
    assert "chapter -> topic -> fact" in rendered.system
    assert "source_time_anchors" in rendered.system
    assert "Use English." in rendered.system


def test_historical_editorial_prompts_keep_their_replay_contract():
    old = get_prompt("episode.knowledge", "episode-knowledge-v19-three-level-chapters")
    assert "论证对象/阶段改变" in old.system_template
    assert "chapter 是连续叙事阶段" in old.system_template
    assert "macro_boundary_before_topic" not in old.constraints


def test_default_scopes_summary_compression_away_from_directory():
    prompt = get_prompt("episode.knowledge")
    rendered = prompt.render(
        source_meta_json="{}", transcript="Source content", language_instructions="Use English."
    )
    assert "summary 字段写作规则（最高优先级）" not in rendered.system
    assert "仅在 summary 内适用" in rendered.system
    assert "不能反过来从 summary 的几句话推导整棵导图" in rendered.system
    assert "章内主题覆盖检查" in rendered.system
    assert "episode-knowledge-v36" not in rendered.system
    assert "Source content" in rendered.user


def test_default_uses_editorial_cluster_review_for_short_news():
    prompt = get_prompt("episode.knowledge")
    assert prompt.version == "episode-knowledge-v43-editorial-summary-compression"
    assert "优先形成两组宏观章节" in prompt.system_template
    assert "不要因为 CD、黄金和家具分属不同产业就拆开它们" in prompt.system_template
    assert "通常8至10条" in prompt.system_template
    assert "对象 + 核心变化/结果" in prompt.system_template
    assert "禁止仅使用“全球商业与科技动态”" in prompt.system_template


def test_default_summary_uses_editorial_narrative_contract():
    prompt = get_prompt("episode.knowledge")
    assert prompt.version == "episode-knowledge-v43-editorial-summary-compression"
    assert "不要把多个事实用分号机械串成清单" in prompt.system_template
    assert "对象 + 核心变化/结果" in prompt.system_template
    assert "为什么重要、造成什么影响或背后的约束" in prompt.system_template
    assert "禁止“YYYY年...资讯涵盖...”或“本期节目涵盖...”" in prompt.system_template
    assert "summary_event_significance_pairing" in prompt.constraints
    assert "summary_semicolon_budget" in prompt.constraints
    assert "最终写成 4 至 6 个以“。”结束的完整句子" in prompt.system_template
    assert "至少 8 条的核心变化" in prompt.system_template
    assert "summary_short_news_major_item_coverage" in prompt.constraints
    assert "超过 400 字视为未通过" in prompt.system_template
    assert "summary_core_outline_boundary" in prompt.constraints


def test_editorial_outro_is_preserved_without_promotional_content():
    prompt = get_prompt("episode.knowledge", "episode-knowledge-v37-editorial-outro-coverage")
    assert "编辑性收尾" in prompt.system_template
    assert "招聘、赞助、订阅" in prompt.system_template
    assert "不能省略" in prompt.system_template


def test_boundary_audit_keeps_market_topics_together_and_covers_qa():
    prompt = get_prompt("episode.knowledge", "episode-knowledge-v38-boundary-qa-audit")
    assert "第一条汽车/餐饮/消费市场消息视为后段章节的起点" in prompt.system_template
    assert "通常保留 8 至 10 个不同问题" in prompt.system_template


def test_editorial_title_candidate_is_source_grounded_and_not_program_specific():
    prompt = get_prompt("episode.knowledge", "episode-knowledge-v39-editorial-chapter-titles")
    assert prompt.version == "episode-knowledge-v39-editorial-chapter-titles"
    assert "2 至 3 个主要对象" in prompt.system_template
    assert "不能凭外部知识补写" in prompt.system_template
    assert "不能固定一个节目专用标题" not in prompt.system_template
