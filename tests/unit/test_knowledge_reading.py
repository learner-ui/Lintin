"""Reading profile is determined from the episode and retained across the pipeline."""

import json

import pytest
from test_knowledge_spine import SEGMENTS
from test_knowledge_spine_editorial import editorial_plan, evidence_output

from podcast_news_lab.episodes.knowledge_spine import validate_spine_plan
from podcast_news_lab.episodes.knowledge_spine_evidence import (
    materialize_reading_output,
    reading_draft_with_sources,
)
from podcast_news_lab.episodes.knowledge_spine_service import EditorialSpineKnowledgeGeneration
from podcast_news_lab.prompts.knowledge_reading_legacy import (
    KNOWLEDGE_READING_PLAN,
    KNOWLEDGE_READING_RENDER,
)
from podcast_news_lab.prompts.registry import get_prompt


def test_source_editor_receives_draft_and_publishes_corrected_preview():
    calls = []
    versions = {
        "episode.knowledge.spine.plan": "episode-knowledge-spine-plan-v5-complete-topic-context",
        "episode.knowledge.spine.render": (
            "episode-knowledge-spine-render-v6-reviewed-reading-draft"
        ),
        "episode.knowledge.spine.review": "episode-knowledge-spine-review-v1-source-editor",
    }

    def run(**kwargs):
        calls.append(kwargs)
        output = evidence_output()
        if kwargs["task"] == "knowledge.plan":
            output = editorial_plan()
            output["editorial_profile"] = {"format": "news_digest", "reason": "两条独立消息"}
        elif kwargs["task"] == "knowledge":
            assert "<draft_to_check>" in kwargs["user"]
            assert '"format": "news_digest"' in kwargs["user"]
            output["chapter_previews"] = ["校订后的第一章。", "校订后的第二章。"]
        validator = kwargs.get("output_validator")
        return {"run_id": str(len(calls)), "output": validator(output) if validator else output}

    service = EditorialSpineKnowledgeGeneration(
        get_prompt=lambda task: get_prompt(task, versions[task]),
        run_ai=run,
        language_instructions=lambda _: "中文",
        plain_text=lambda text: text,
    )
    result = service.generate(
        1,
        episode={
            "title": "标题不决定类型",
            "podcast_title": "播客",
            "podcast_author": "",
            "description": "",
            "duration_seconds": 60,
        },
        transcript="".join(s["text"] for s in SEGMENTS),
        transcript_language="zh",
        segments=SEGMENTS,
        corrected_sha256="a" * 64,
        provider={"model": "gemini"},
        provider_id=7,
    )
    assert [c["task"] for c in calls] == ["knowledge.plan", "knowledge.draft", "knowledge"]
    assert result["output"]["outline"][0]["preview"] == "校订后的第一章。"
    catalog = json.loads(
        calls[0]["user"].split("<source_catalog>\n")[1].split("\n</source_catalog>")[0]
    )
    assert catalog[0]["text"] == SEGMENTS[0]["text"]


def test_profile_survives_normalization_without_mutating_source():
    plan = editorial_plan()
    plan["editorial_profile"] = {"format": "interview", "reason": "本集为新闻播客的访谈特辑"}
    normalized = validate_spine_plan(plan, SEGMENTS)
    assert normalized["editorial_profile"] == plan["editorial_profile"]
    normalized["editorial_profile"]["format"] = "news_digest"
    assert plan["editorial_profile"]["format"] == "interview"


def test_invalid_stage_gets_one_feedback_attempt_with_unchanged_source():
    calls = []

    def fail(**kwargs):
        calls.append(kwargs)
        raise ValueError("source index outside topic")

    service = EditorialSpineKnowledgeGeneration(
        get_prompt=get_prompt, run_ai=fail,
        language_instructions=lambda _: "中文", plain_text=lambda text: text,
    )
    with pytest.raises(ValueError, match="outside topic"):
        service._run_editorial_stage(user="完整来源与锁定主干", system="规则", task="knowledge")
    assert len(calls) == 2
    assert calls[1]["user"].startswith(calls[0]["user"])
    assert "source index outside topic" in calls[1]["user"]
    assert calls[0]["system"] == calls[1]["system"]


@pytest.mark.parametrize(
    "profile", [{}, {"format": "english"}, {"format": "interview", "reason": ""}]
)
def test_invalid_profile_is_rejected(profile):
    plan = editorial_plan()
    plan["editorial_profile"] = profile
    with pytest.raises(ValueError):
        validate_spine_plan(plan, SEGMENTS)


def test_reading_prompts_render_full_source_and_lock_plan():
    for definition in (KNOWLEDGE_READING_PLAN, KNOWLEDGE_READING_RENDER):
        assert get_prompt(definition.prompt_id, definition.version) == definition
        values = dict(
            source_meta_json='{"title":"误导性标题"}',
            source_catalog_json='[{"source_index":0,"text":"完整原句"}]',
            transcript="正文包含与标题不同的访谈",
            language_instructions="中文",
        )
        if definition == KNOWLEDGE_READING_RENDER:
            values["locked_spine_json"] = '{"editorial_profile":{"format":"interview"}}'
        output = definition.render(**values)
        assert "正文包含与标题不同的访谈" in output.user
        assert "完整原句" in output.user
        with pytest.raises(ValueError):
            definition.render(transcript="缺少上下文")


def test_news_planner_distinguishes_reading_blocks_from_events():
    definition = get_prompt("episode.knowledge.spine.plan")
    values = dict(
        source_meta_json='{"title":"综合快讯"}',
        source_catalog_json='[{"source_index":0,"text":"本条消息的完整原文"}]',
        transcript="多条消息按原文顺序播报，之后进入独立专题。",
        language_instructions="中文",
    )
    prompt = definition.render(**values)
    assert definition.version == "episode-knowledge-spine-plan-v9-news-reading-blocks"
    assert "新闻按宏观报道板块分章、按独立事件分主题" in prompt.system
    assert "新闻按独立事件，" not in prompt.system
    assert "不把所有节目强制分成两章" in prompt.system
    assert "保留节目顺序" in prompt.system
    assert "本条消息的完整原文" in prompt.user
    assert values["transcript"] in prompt.user
    old = get_prompt(
        definition.prompt_id, "episode-knowledge-spine-plan-v8-substantive-reading-chapters",
    ).render(**values)
    assert "新闻按独立事件，" in old.system
    assert prompt.user == old.user


def test_source_editor_keeps_chapter_titles_at_the_macro_level():
    definition = get_prompt("episode.knowledge.spine.edit")
    prompt = definition.render(items_json='[{"id":"chapter/0"}]', language_instructions="中文")
    assert definition.version == "episode-knowledge-spine-edit-v16-dedicated-highlight-copyedit"
    assert "outline的title概括这一整组" in prompt.system
    assert "topic_title才点明具体公司、产品或事件" in prompt.system
    assert '"id":"chapter/0"' in prompt.user


def reading_output():
    output = evidence_output()
    output["summary_source_indices"] = [0, 2]
    output["takeaways"] = [{"text": "新品改善清洁死角。", "source_indices": [0, 1]}]
    output["highlights"] = [{"reason": "原声观察", "source_indices": [0, 1]}]
    return output


def test_highlight_editor_selects_from_source_without_weak_draft_anchor():
    calls = []
    draft = reading_output()
    draft["highlights"][0]["quote"] = "悬空的它"
    version = "episode-knowledge-highlights-edit-v13-unanchored-source-thought"

    def prompt(task):
        return get_prompt(task, version) if task.endswith("highlights.edit") else get_prompt(task)

    def run(**kwargs):
        items = json.loads(kwargs["user"].split("<items>\n")[1].split("\n</items>")[0])
        calls.append(items)
        edits = []
        for item in items:
            if item["id"].startswith("highlights/"):
                assert set(item) == {"id", "source"}
                assert [s["text"] for s in item["source"]] == [s["text"] for s in SEGMENTS]
                content = {"quote_start": "戴森推出新产品", "quote_end": "进入口腔护理市场。",
                           "punctuation_edits": [], "reason": "清楚的原句"}
                indices = [0, 1]
            else:
                content, indices = item["draft"], item["source_indices"]
            edits.append({"id": item["id"], "source_reading": "原文", "changes": [],
                          "content": content, "source_indices": indices})
        return {"run_id": "fixture", "output": kwargs["output_validator"]({"edits": edits})}

    service = EditorialSpineKnowledgeGeneration(
        get_prompt=prompt, run_ai=run, language_instructions=lambda _: "中文",
        plain_text=lambda value: value,
    )
    output, _, _ = service._copyedit(
        draft=draft, plan=editorial_plan(), segments=SEGMENTS, episode_id=1,
        provider={"model": "gemini"}, provider_id=7, transcript_language="zh", render_meta={},
    )
    assert output["highlights"][0]["quote"] == SEGMENTS[0]["text"]
    assert output["highlights"][0]["source_indices"] == [0, 1]
    assert draft["highlights"][0]["quote"] == "悬空的它"
    assert any("draft" in item for batch in calls for item in batch)


def test_faithful_highlight_editor_is_used_by_production_copyedit_and_cached_replay():
    version = "episode-knowledge-highlights-edit-v18-faithful-readable-thought"
    draft = reading_output()
    draft["highlights"][0]["quote"] = SEGMENTS[0]["text"]
    display = "戴森将新产品的方向选在了口腔护理市场。"
    validated_runs = []

    def prompt(task):
        return get_prompt(task, version) if task.endswith("highlights.edit") else get_prompt(task)

    def run(**kwargs):
        items = json.loads(kwargs["user"].split("<items>\n")[1].split("\n</items>")[0])
        edits = []
        for item in items:
            content = dict(item["draft"])
            if item["id"].startswith("highlights/"):
                assert kwargs["prompt_version"] == version
                assert "补句子必要成分" in kwargs["system"]
                assert "reason" not in item["draft"]
                content["display_quote"] = display
                content["reason"] = "产品方向"
            edits.append({"id": item["id"], "content": content,
                          "source_indices": item.get("source_indices", [0, 1])})
        output = kwargs["output_validator"]({"edits": edits})
        result = {"run_id": str(len(validated_runs)), "output": output,
                  "prompt_version": kwargs["prompt_version"]}
        validated_runs.append((kwargs["user"], result))
        return result

    service = EditorialSpineKnowledgeGeneration(
        get_prompt=prompt, run_ai=run, language_instructions=lambda _: "中文",
        plain_text=lambda value: value,
    )
    args = dict(
        draft=draft, plan=editorial_plan(), segments=SEGMENTS, episode_id=1,
        provider={"model": "gemini"}, provider_id=7, transcript_language="zh", render_meta={},
    )
    edited, _, meta = service._copyedit(**args)
    assert edited["highlights"][0]["display_mode"] == "faithful_edit"
    assert materialize_reading_output(edited, SEGMENTS)["highlights"][0]["text"] == display
    assert any(m["prompt_version"] == version for m in meta)
    service._reusable_stage = lambda **kw: next(
        result for user, result in validated_runs if user == kw["user"]
    )
    count = len(validated_runs)
    assert service._copyedit(**args)[0] == edited
    assert len(validated_runs) == count


def test_final_summary_renders_single_paragraph_rule_and_preserves_v3_replay():
    values = dict(
        source_meta_json='{"title":"单集"}',
        locked_spine_json='{"chapters":[{"title":"实质话题"}]}',
        source_catalog_json='[{"source_index":0,"text":"原文中的必要限定"}]',
        transcript="完整逐字稿，包含所有话题。",
        language_instructions="用中文回答",
    )
    definition = get_prompt("episode.knowledge.spine.summary")
    rendered = definition.render(**values)
    assert definition.version == (
        "episode-knowledge-spine-summary-v4-single-paragraph-300-350"
    )
    assert "一段300—350字左右" in rendered.system
    assert "不换行分段" in rendered.system
    assert "1—2个自然段" not in rendered.system
    assert "300—450字" not in rendered.system
    assert "完整逐字稿，包含所有话题。" in rendered.user
    assert "原文中的必要限定" in rendered.user
    assert "实质话题" in rendered.user
    assert "计划、审批、部分、可能和观点归属属于事实本身" in rendered.system
    assert "direct_final_overview" in definition.constraints
    previous = get_prompt(
        definition.prompt_id, "episode-knowledge-spine-summary-v3-source-time-and-scope",
    ).render(**values)
    assert "1—2个自然段" in previous.system
    assert "300—450字" in previous.system
    assert previous.user == rendered.user
    with pytest.raises(ValueError):
        definition.render(transcript="缺少来源与章节")


def test_source_editor_has_original_and_neighbor_context_without_rewriting_draft():
    draft = reading_output()
    result = reading_draft_with_sources(draft, editorial_plan(), SEGMENTS)
    context = result["takeaways"][0]["source_context"]
    assert [item["text"] for item in context] == [s["text"] for s in SEGMENTS[:3]]
    assert context[0]["selected"] is True
    assert context[2]["selected"] is False
    assert "source_context" not in draft["takeaways"][0]
    assert result["chapter_previews_to_check"][1]["source_context"][-1]["text"] == (
        SEGMENTS[-1]["text"]
    )


def test_highlight_is_original_even_if_model_authors_a_false_quote():
    raw = reading_output()
    raw["highlights"][0]["text"] = "模型代写的绝对判断"
    result = materialize_reading_output(raw, SEGMENTS)
    assert result["takeaways"] == ["新品改善清洁死角。"]
    assert result["highlights"][0]["text"] == " ".join(s["text"] for s in SEGMENTS[:2])
    assert raw["highlights"][0]["text"] == "模型代写的绝对判断"


@pytest.mark.parametrize("indices", [[], [0, 2], [1, 0], [0, 0], [999], [False]])
def test_highlights_cannot_join_unrelated_or_invented_source(indices):
    raw = reading_output()
    raw["highlights"][0]["source_indices"] = indices
    with pytest.raises(ValueError):
        materialize_reading_output(raw, SEGMENTS)


@pytest.mark.parametrize("missing_keyword_on_first_draft", [False, True])
@pytest.mark.parametrize("direct_overview", [False, True])
def test_current_reading_workflow_checks_sources_and_keeps_public_dto(
    missing_keyword_on_first_draft, direct_overview,
):
    calls = []

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = editorial_plan()
            output["editorial_profile"] = {"format": "news_digest", "reason": "独立新闻"}
        elif "<items>" in kwargs["user"]:
            items = json.loads(kwargs["user"].split("<items>\n")[1].split("\n</items>")[0])
            output = {"edits": [
                {"id": item["id"], "changes": [], "content": (
                    {**item["draft"], "display_quote": item["draft"]["quote"], "reason": "原声认识"}
                    if item["id"].startswith("highlights/") else item["draft"]
                 ),
                 "source_indices": item.get("source_indices", item.get("focus_source_indices"))
                 or [item["source"][0]["source_index"]]}
                for item in items
            ]}
        else:
            output = reading_output()
            output["highlights"][0]["quote"] = SEGMENTS[1]["text"]
            if (missing_keyword_on_first_draft and kwargs["task"] == "knowledge.draft"
                    and sum(c["task"] == "knowledge.draft" for c in calls) == 1):
                output["keywords"][0].pop("term")
            if kwargs["task"] in {"knowledge.summary", "knowledge"}:
                assert '<locked_spine>' in kwargs["user"]
                output["chapter_previews"] = [
                    {"chapter_index": 0, "preview": "原文支持的第一章。"},
                    {"chapter_index": 1, "preview": "原文支持的第二章。"},
                ]
                if direct_overview:
                    assert "一段300—350字左右" in kwargs["system"]
                    assert "1—2个自然段" not in kwargs["system"]
                    output["takeaways"] = ["Summary must not overwrite edited takeaways"]
        validator = kwargs.get("output_validator")
        return {"run_id": str(len(calls)), "output": validator(output) if validator else output}

    service = EditorialSpineKnowledgeGeneration(
        get_prompt=lambda task: get_prompt(
            task, "episode-knowledge-spine-summary-v1-complete-reading-overview"
            if task == "episode.knowledge.spine.summary" and not direct_overview else None,
        ), run_ai=run,
        language_instructions=lambda _: "中文", plain_text=lambda text: text,
    )
    result = service.generate(
        1, episode={"title": "单集", "podcast_title": "播客", "podcast_author": "",
                    "description": "", "duration_seconds": 60},
        transcript="".join(s["text"] for s in SEGMENTS), transcript_language="zh",
        segments=SEGMENTS, corrected_sha256="a" * 64,
        provider={"model": "gemini"}, provider_id=7,
    )
    assert [c["task"] for c in calls] == [
        "knowledge.plan", "knowledge.draft",
        *(["knowledge.draft"] if missing_keyword_on_first_draft else []),
        "knowledge.edit", "knowledge.edit", "knowledge.edit",
        *([] if direct_overview else ["knowledge.summary"]), "knowledge",
    ]
    assert result["output"]["takeaways"] == ["新品改善清洁死角。"]
    assert result["output"]["highlights"][0]["source_segment_ids"] == ["s0", "s1"]
    assert calls[-1]["citations"][0]["prompt_id"] == (
        "episode.knowledge.spine.summary" if direct_overview else "episode.knowledge.spine.edit"
    )
