import json
from copy import deepcopy

import pytest
from test_knowledge_spine import SEGMENTS, plan, renderer

from podcast_news_lab.episodes.knowledge_spine import assemble_spine_output, validate_spine_plan
from podcast_news_lab.episodes.knowledge_spine_evidence import resolve_spine_evidence
from podcast_news_lab.episodes.knowledge_spine_service import EditorialSpineKnowledgeGeneration
from podcast_news_lab.prompts.registry import get_prompt


def editorial_plan():
    result = plan()
    for chapter in result["chapters"]:
        chapter["preview"] = "两句连贯说明。句子数量不决定主题数量。"
        for topic in chapter["topics"]:
            topic.pop("summary_sentence")
    return result


def test_chapter_prose_does_not_create_or_drop_topics():
    locked = validate_spine_plan(editorial_plan(), SEGMENTS)
    output = assemble_spine_output(
        renderer(),
        locked,
        episode_title="测试",
        segments=SEGMENTS,
        transcript="".join(row["text"] for row in SEGMENTS),
    )
    assert output["outline"][0]["preview"] == locked["chapters"][0]["preview"]
    assert len(output["mindmap"]["children"][0]["children"]) == 1
    assert output["outline"][0]["title"] == output["mindmap"]["children"][0]["name"]


def evidence_output():
    raw = renderer()
    for ci, chapter in enumerate(raw["mindmap"]["children"]):
        for topic in chapter["children"]:
            for fact in topic["children"]:
                fact.pop("source_quote")
                fact["source_indices"] = [0, 1] if ci == 0 else [2]
    raw["qa"] = [
        {
            "question": "两个市场有何变化？",
            "answer": "分别出现新品与门店收缩。",
            "source_indices": [0, 2],
        }
    ]
    raw["keywords"] = [
        {"term": "冲牙功能", "description": "新产品用来改善清洁死角的功能。", "source_indices": [1]}
    ]
    return raw


def resolved(raw):
    locked = editorial_plan()
    output = assemble_spine_output(
        raw,
        locked,
        episode_title="测试",
        segments=SEGMENTS,
        transcript="".join(row["text"] for row in SEGMENTS),
    )
    return resolve_spine_evidence(output, raw, locked, SEGMENTS)


def test_full_support_survives_a_short_display_anchor_and_raw_is_unchanged():
    raw = evidence_output()
    before = deepcopy(raw)
    output = resolved(raw)
    fact = output["mindmap"]["children"][0]["children"][0]["children"][0]
    assert len(fact["source_evidence"]["units"]) == 2
    assert fact["source_quote"] == SEGMENTS[0]["text"]
    assert fact["source_segment_ids"] == ["s0", "s1"]
    assert output["qa"][0]["source_segment_ids"] == ["s0", "s2"]
    assert output["keywords"][0]["keyword"] == "冲牙功能"
    assert output["keywords"][0]["explanation"] == "新产品用来改善清洁死角的功能。"
    assert raw == before


@pytest.mark.parametrize("indices", [[], [2], [-1], [False], [0, 0], [999]])
def test_rejects_missing_duplicate_and_out_of_topic_support(indices):
    raw = evidence_output()
    raw["mindmap"]["children"][0]["children"][0]["children"][0]["source_indices"] = indices
    with pytest.raises(ValueError):
        resolved(raw)


def test_editorial_prompt_is_explicit_and_default_remains_replayable():
    definition = get_prompt(
        "episode.knowledge.spine.render", "episode-knowledge-spine-render-v2-editorial-compression"
    )
    rendered = definition.render(
        source_meta_json="{}",
        locked_spine_json="{}",
        source_catalog_json="[]",
        transcript="唯一测试原文",
        language_instructions="中文",
    )
    assert "唯一测试原文" in rendered.user
    assert get_prompt(definition.prompt_id, "episode-knowledge-spine-render-v1").version == (
        "episode-knowledge-spine-render-v1"
    )
    with pytest.raises(ValueError):
        definition.render(transcript="缺少输入")


def test_short_support_is_retained_when_later_selected_support_is_displayable():
    raw = evidence_output()
    short_segments = deepcopy(SEGMENTS)
    short_segments[0]["text"] = "发布新品。"
    locked = editorial_plan()
    output = assemble_spine_output(
        raw,
        locked,
        episode_title="测试",
        segments=short_segments,
        transcript="".join(row["text"] for row in short_segments),
    )
    output = resolve_spine_evidence(output, raw, locked, short_segments)
    fact = output["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_segment_ids"] == ["s0", "s1"]
    assert fact["source_evidence"]["units"][0]["text"] == "发布新品。"
    assert fact["source_evidence"]["display_unit_index"] == 1
    assert fact["source_quote"] == SEGMENTS[1]["text"]
    assert fact["start_seconds"] == SEGMENTS[1]["start_seconds"]


def test_long_only_selected_support_has_a_bounded_display_without_losing_evidence():
    raw = evidence_output()
    segments = deepcopy(SEGMENTS)
    text = "  完整原始段落及其限定条件必须全部保留。" * 100
    segments[0]["text"] = text
    raw["mindmap"]["children"][0]["children"][0]["children"][0]["source_indices"] = [0]
    locked = editorial_plan()
    assembled = assemble_spine_output(raw, locked, episode_title="测试", segments=segments,
        transcript="".join(row["text"] for row in segments))
    output = resolve_spine_evidence(assembled, raw, locked, segments)
    fact = output["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_evidence"]["units"][0]["text"] == text
    assert fact["source_segment_ids"] == ["s0"]
    assert fact["start_seconds"] == segments[0]["start_seconds"]
    assert 12 <= len("".join(fact["source_quote"].split())) <= 800
    assert fact["source_quote"] in text
    assert fact["source_evidence"]["display_span_coordinate"] == "unit-text-unicode-codepoints-v1"
    span = fact["source_evidence"]["display_span"][0]
    assert span["unit_index"] == 0
    assert text[span["start_character"]:span["end_character"]] == fact["source_quote"]


def test_short_only_support_cannot_borrow_an_unselected_display_anchor():
    raw = evidence_output()
    short_segments = deepcopy(SEGMENTS)
    short_segments[0]["text"] = "发布新品。"
    raw["mindmap"]["children"][0]["children"][0]["children"][0]["source_indices"] = [0]
    locked = editorial_plan()
    output = assemble_spine_output(
        raw,
        locked,
        episode_title="测试",
        segments=short_segments,
        transcript="".join(row["text"] for row in short_segments),
    )
    with pytest.raises(ValueError, match="no selected support"):
        resolve_spine_evidence(output, raw, locked, short_segments)


def test_v3_service_exposes_local_indices_and_returns_production_keyword_fields():
    calls = []

    def run_ai(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = editorial_plan()
        else:
            user = kwargs["user"]
            locked = json.loads(user.split("<locked_spine>\n")[1].split("\n</locked_spine>")[0])
            assert locked["chapters"][1]["chapter_index"] == 1
            assert locked["chapters"][1]["topics"][0]["topic_index"] == 0
            catalog = json.loads(
                user.split("<source_catalog>\n")[1].split("\n</source_catalog>")[0]
            )
            assert catalog[1]["text"] == SEGMENTS[1]["text"]
            output = evidence_output()
        return {"run_id": f"run-{len(calls)}", "output": kwargs["output_validator"](output)}

    versions = {
        "episode.knowledge.spine.plan": "episode-knowledge-spine-plan-v3-macro-navigation",
        "episode.knowledge.spine.render": (
            "episode-knowledge-spine-render-v3-selected-support-navigation"
        ),
    }
    service = EditorialSpineKnowledgeGeneration(
        get_prompt=lambda task: get_prompt(task, versions[task]),
        run_ai=run_ai,
        language_instructions=lambda _: "中文",
        plain_text=lambda text: text,
    )
    result = service.generate(
        1,
        episode={
            "title": "测试节目",
            "podcast_title": "测试播客",
            "podcast_author": "作者",
            "description": "",
            "duration_seconds": 30,
        },
        transcript="".join(row["text"] for row in SEGMENTS),
        transcript_language="zh",
        segments=SEGMENTS,
        corrected_sha256="a" * 64,
        provider={"model": "gemini-fixture"},
        provider_id=7,
    )
    assert [call["task"] for call in calls] == ["knowledge.plan", "knowledge"]
    assert result["output"]["keywords"][0]["explanation"] == "新产品用来改善清洁死角的功能。"
