from copy import deepcopy

import pytest
from test_knowledge_reading import reading_output
from test_knowledge_spine import SEGMENTS
from test_knowledge_spine_editorial import editorial_plan

from podcast_news_lab.episodes.knowledge_highlights import (
    clean_highlight_display,
    clean_selected_highlight_display,
    highlight_quote_between,
    highlight_quote_candidates,
    punctuate_highlight_candidate,
    render_highlight_quote,
    select_highlight_quote,
    validate_highlight_display,
)
from podcast_news_lab.episodes.knowledge_reading_edit import (
    apply_reading_edits,
    reading_edit_items,
    validate_reading_edits,
)
from podcast_news_lab.episodes.knowledge_spine import assemble_spine_output
from podcast_news_lab.episodes.knowledge_spine_evidence import (
    materialize_reading_output,
    resolve_spine_evidence,
)
from podcast_news_lab.prompts.registry import get_prompt


def test_quote_inside_run_on_source_does_not_include_next_news_or_change_sources():
    rows = [
        {
            "text": "前面的铺垫 很长 产品 对 用户 干扰 更少 可以 远离 屏幕 "
            "追踪 健康状况 下一条报道公司采购芯片"
        }
    ]
    before = deepcopy(rows)
    result = select_highlight_quote("产品对用户干扰更少，可以远离屏幕追踪健康状况。", rows)
    assert result["text"] == "产品对用户干扰更少，可以远离屏幕追踪健康状况。"
    assert result["source_quote"] == "产品对用户干扰更少可以远离屏幕追踪健康状况"
    assert len(result["display_span"]) == 1
    part = result["display_span"][0]
    assert rows[0]["text"][part["start_character"] : part["end_character"]] == (
        "产品 对 用户 干扰 更少 可以 远离 屏幕 追踪 健康状况"
    )
    assert rows == before


def test_selected_quote_and_start_are_independent_of_complete_background_support():
    rows = deepcopy(SEGMENTS)
    rows[0]["text"] = "这是完整的背景，解释了报道中的竞争环境。"
    rows[1]["text"] = "前面的铺垫。只有部分城市的门店开始调整，尚未完成所有审批。另一个话题。"
    draft = reading_output()
    draft["highlights"] = [
        {
            "quote": "只有部分城市的门店开始调整，尚未完成所有审批。",
            "reason": "限定了变化的范围和状态。",
            "source_indices": [0, 1],
        }
    ]
    raw = materialize_reading_output(draft, rows)
    assembled = assemble_spine_output(
        raw,
        editorial_plan(),
        episode_title="测试",
        segments=rows,
        transcript="".join(r["text"] for r in rows),
    )
    output = resolve_spine_evidence(assembled, raw, editorial_plan(), rows)
    item = output["highlights"][0]
    assert item["text"] == draft["highlights"][0]["quote"]
    assert "前面的铺垫" not in item["source_quote"]
    assert item["start_seconds"] == rows[1]["start_seconds"]
    assert [unit["text"] for unit in item["source_evidence"]["units"]] == [
        r["text"] for r in rows[:2]
    ]
    assert item["source_evidence"]["display_unit_index"] == 1
    assert "quote" not in item


def test_copyeditor_retains_selected_quote_through_existing_production_path():
    rows = deepcopy(SEGMENTS)
    rows[0]["text"] = "背景介绍。服务只在部分城市试运行，尚未全面推广。接下来换个话题。"
    draft = reading_output()
    draft["highlights"] = [
        {
            "quote": "服务只在部分城市试运行，尚未全面推广。",
            "reason": "展示试运行范围。",
            "source_indices": [0],
        }
    ]
    item = next(
        i for i in reading_edit_items(draft, editorial_plan(), rows) if i["kind"] == "highlights"
    )
    edit = {"id": item["id"], "content": item["draft"], "source_indices": [0]}
    checked = validate_reading_edits({"edits": [edit]}, [item])
    result, _ = apply_reading_edits(draft, editorial_plan(), checked["edits"])
    assert (
        materialize_reading_output(result, rows)["highlights"][0]["text"] == item["draft"]["quote"]
    )
    edit["content"] = {**item["draft"], "quote": "服务已在全部城市运行，完成了全面推广。"}
    with pytest.raises(ValueError, match="contiguous"):
        validate_reading_edits({"edits": [edit]}, [item])


@pytest.mark.parametrize(
    ("source", "quote"),
    [
        ("只有部分城市参与试点，尚未覆盖其他地区。", "所有城市参与试点，已经覆盖其他地区。"),
        ("这项业务增长3.5%，仍然处于试运行阶段。", "这项业务增长35%，仍然处于试运行阶段。"),
        ("业务增长3.5%，目前仍然处于试运行阶段。", "业务增长3.5，目前仍然处于试运行阶段。"),
        ("第一点值得注意。这是不能忽略的反例。最后仍需批准。", "第一点值得注意。最后仍需批准。"),
    ],
)
def test_rejects_invention_numeric_drift_and_noncontiguous_cherry_picking(source, quote):
    with pytest.raises(ValueError):
        select_highlight_quote(quote, [{"text": source}])


def test_english_quote_can_cross_adjacent_rows_without_becoming_the_whole_answer():
    rows = [
        {"text": "The interviewer asked about execution. Good ideas still need feedback."},
        {"text": "Customers tell us where the product breaks. We then discussed pricing."},
    ]
    quote = "Good ideas still need feedback. Customers tell us where the product breaks."
    selected = select_highlight_quote(quote, rows)
    assert selected["text"] == quote
    assert len(selected["display_span"]) == 2
    assert "pricing" not in selected["source_quote"]


def test_candidate_selection_keeps_exact_source_and_background_without_rewriting():
    rows = [
        {
            "source_index": 12,
            "text": "收入占比超过一半，服务器需求的季节性波动较小，能够抵消消费电子淡旺季的起伏。",
        }
    ]
    candidates = highlight_quote_candidates(rows)
    chosen = next(
        c for c in candidates if c["text"].startswith("服务器需求") and c["text"].endswith("起伏。")
    )
    item = {
        "id": "highlights/0",
        "kind": "highlights",
        "source": rows,
        "source_indices": [12],
        "draft": {"quote": rows[0]["text"], "reason": "业务特点"},
        "quote_candidates": candidates,
    }
    raw = {
        "edits": [
            {
                "id": item["id"],
                "source_indices": [12],
                "content": {"quote_id": chosen["quote_id"], "reason": "解释业务互补"},
            }
        ]
    }
    result = validate_reading_edits(raw, [item])
    assert result["edits"][0]["content"]["quote"] == chosen["text"]
    assert "收入占比" not in result["edits"][0]["content"]["quote"]
    assert raw["edits"][0]["content"]["quote_id"] == chosen["quote_id"]
    raw["edits"][0]["content"]["quote_id"] = "invented"
    with pytest.raises(ValueError, match="supplied quote_id"):
        validate_reading_edits(raw, [item])


def test_candidate_prompts_share_selection_rules_and_keep_old_versions_replayable():
    field = get_prompt(
        "episode.knowledge.highlights",
        "episode-knowledge-highlights-v1-short-source-quotes",
    )
    rendered = field.render(
        language_instructions="中文",
        source_meta_json='{"duration_seconds":600}',
        source_catalog_json='[{"source_index":0,"text":"唯一来源，保留条件。"}]',
    )
    assert "唯一来源，保留条件。" in rendered.user
    assert "中文通常25—70字，英文15—40词" in rendered.system
    for prompt_id, version in [
        (
            "episode.knowledge.spine.render",
            "episode-knowledge-spine-render-v10-short-highlight-quotes",
        ),
        ("episode.knowledge.spine.edit", "episode-knowledge-spine-edit-v9-short-highlight-quotes"),
    ]:
        candidate = get_prompt(prompt_id, version)
        assert "中文通常25—70字，英文15—40词" in candidate.system_template
        assert "selected_highlight_quotes" in candidate.constraints
    assert (
        "不代写text"
        in get_prompt(
            "episode.knowledge.spine.render",
            "episode-knowledge-spine-render-v9-local-copyedit-draft",
        ).system_template
    )


def test_selected_candidate_allows_punctuation_repair_but_not_word_or_boundary_changes():
    source = "信用卡从银行的增量业务。变成了需要控制风险的存量业务。"
    item = {
        "id": "highlights/0",
        "kind": "highlights",
        "source": [{"source_index": 0, "text": source}],
        "draft": {"quote": source, "reason": "业务变化"},
        "quote_candidates": [{"quote_id": "q0", "text": source}],
    }
    edit = {
        "id": item["id"],
        "source_indices": [0],
        "content": {
            "quote_id": "q0",
            "quote": source.replace("业务。变成", "业务变成"),
            "reason": "业务变化",
        },
    }
    output = validate_reading_edits({"edits": [edit]}, [item])
    assert output["edits"][0]["content"]["quote"] == source.replace("业务。变成", "业务变成")
    for quote in [source.replace("需要", "无需"), "变成了需要控制风险的存量业务。"]:
        edit["content"]["quote"] = quote
        with pytest.raises(ValueError):
            validate_reading_edits({"edits": [edit]}, [item])


def test_default_draft_and_field_share_one_thought_selection_with_separate_copyediting():
    field = get_prompt("episode.knowledge.highlights")
    draft = get_prompt("episode.knowledge.spine.render")
    editor = get_prompt("episode.knowledge.spine.edit")
    highlight_editor = get_prompt("episode.knowledge.highlights.edit")
    assert field.version == "episode-knowledge-highlights-v4-one-thought-per-card"
    assert draft.version == "episode-knowledge-spine-render-v13-one-thought-highlights"
    for prompt in (field, draft):
        assert "一张卡只承载一个核心认识" in prompt.system_template
        assert "时长不决定线性增加条数" in prompt.system_template
    assert "dedicated_highlight_copyedit" in editor.constraints
    assert (
        highlight_editor.version
        == "episode-knowledge-highlights-edit-v25-faithful-voice-and-scope"
    )
    rendered = highlight_editor.render(
        items_json='[{"id":"highlights/0","source":[{"text":"原文完整背景"}]}]',
        language_instructions="用中文",
    )
    assert "原文完整背景" in rendered.user
    assert "display_quote" in rendered.system
    assert "EXACT consecutive original words" in rendered.system
    assert "faithful_highlight_display" in highlight_editor.constraints
    assert "No new facts" in rendered.system and "I think" in rendered.system


def test_punctuation_edits_do_not_retype_words_or_change_numeric_meaning():
    assert (
        punctuate_highlight_candidate(
            "成本。仍然会上升，",
            [
                {"after": "成本", "mark": ""},
                {"after": "上升", "mark": "。"},
            ],
        )
        == "成本仍然会上升。"
    )
    with pytest.raises(ValueError):
        punctuate_highlight_candidate("增长3.5%，但仍然没有盈利。", [{"after": "3", "mark": ""}])
    with pytest.raises(ValueError):
        punctuate_highlight_candidate(
            "业务增长，另一项业务下降。",
            [{"after": "业务", "mark": "。"}],
        )
    with pytest.raises(ValueError):
        punctuate_highlight_candidate(
            "业务增长，但仍然没有盈利。",
            [{"after": "但", "mark": "已经"}],
        )


def test_boundaries_recover_a_sentence_without_asr_punctuation():
    source = "前面的消息 智能戒指对用户干扰更少 使用者能远离屏幕同时追踪健康状况 下一条新闻讲芯片"
    quote = highlight_quote_between("智能戒指对用户", "追踪健康状况", [{"text": source}])
    assert quote == "智能戒指对用户干扰更少使用者能远离屏幕同时追踪健康状况"
    with pytest.raises(ValueError):
        highlight_quote_between("智能眼镜", "健康状况", [{"text": source}])


def test_english_punctuation_cannot_merge_words_and_cjk_anchor_can_include_separator():
    assert (
        punctuate_highlight_candidate(
            "Models become, you know, useful.",
            [
                {"after": "become,", "mark": ""},
            ],
        )
        == "Models become you know, useful."
    )
    assert (
        punctuate_highlight_candidate(
            "基础投入不止一。分钱。",
            [
                {"after": "一。", "mark": ""},
                {"after": "分钱。", "mark": "。"},
            ],
        )
        == "基础投入不止一分钱。"
    )


def test_audited_display_removes_filler_and_repetition_but_keeps_exact_source():
    source = "We, you know, need to, to keep the difficult conditions, not remove them."
    item = {
        "quote": source,
        "cleanup_edits": [
            {"source": "you know, ", "target": "", "kind": "filler"},
            {"source": "to, to", "target": "to", "kind": "repetition"},
        ],
        "punctuation_edits": [{"after": "We", "mark": " "}],
    }
    result = render_highlight_quote(item, [{"text": source}])
    assert result["text"] == "We need to keep the difficult conditions, not remove them."
    assert result["source_quote"] == source[:-1]
    assert result["display_span"][0]["end_character"] == len(source) - 1
    assert result["display_cleanup"]["input_quote"] == source
    assert len(result["display_cleanup"]["edits"]) == 2


@pytest.mark.parametrize(
    "edit",
    [
        {"source": "not", "target": "", "kind": "filler"},
        {"source": "maybe", "target": "", "kind": "filler"},
        {"source": "33", "target": "3", "kind": "repetition"},
        {"source": "不不", "target": "不", "kind": "repetition"},
        {"source": "not not", "target": "not", "kind": "repetition"},
        {"source": "kind of", "target": "", "kind": "filler"},
        {"source": "CE O", "target": "CTO", "kind": "word_boundary"},
        {"source": "like", "target": "", "kind": "filler"},
    ],
)
def test_speech_cleanup_rejects_facts_qualifiers_negations_and_partial_words(edit):
    text = "Unlike others, maybe 33 people do not not agree, 不不。CE O kind of matters."
    with pytest.raises(ValueError):
        clean_highlight_display(text, [edit])


def test_cleanup_requires_occurrence_and_replays_sequential_source_coordinates():
    text = "We, you know, need patience, you know, because evidence matters."
    edit = {"source": "you know, ", "target": "", "kind": "filler"}
    with pytest.raises(ValueError, match="uniquely"):
        clean_highlight_display(text, [edit])
    cleaned, audit = clean_highlight_display(text, [{**edit, "occurrence": 2}])
    assert cleaned == "We, you know, need patience, because evidence matters."
    assert text[audit[0]["start_character"] : audit[0]["end_character"]] == edit["source"]


def test_source_editor_cleanup_survives_materialization_and_keeps_full_evidence():
    rows, plan, draft = deepcopy(SEGMENTS), editorial_plan(), reading_output()
    source = "当时那家公司的 CE O 说，嗯，我我只能解释规则，但不能改变这个决定。"
    rows[0]["text"] = source
    draft["highlights"] = [{"quote": source, "reason": "规则的边界。", "source_indices": [0]}]
    item = next(i for i in reading_edit_items(draft, plan, rows) if i["kind"] == "highlights")
    raw_edit = {
        "edits": [
            {
                "id": item["id"],
                "source_indices": [0],
                "content": {
                    "quote_start": "当时那家公司的",
                    "quote_end": "改变这个决定",
                    "reason": "规则的边界。",
                    "punctuation_edits": [],
                    "cleanup_edits": [
                        {"source": "CE O", "target": "CEO", "kind": "word_boundary"},
                        {"source": "嗯，", "target": "", "kind": "filler"},
                        {"source": "我我", "target": "我", "kind": "repetition"},
                    ],
                },
            }
        ]
    }
    checked = validate_reading_edits(raw_edit, [item])
    assert validate_reading_edits(checked, [item]) == checked  # Cached run replay.
    edited, _ = apply_reading_edits(draft, plan, checked["edits"])
    raw = materialize_reading_output(edited, rows)
    assembled = assemble_spine_output(
        raw, plan, episode_title="测试", segments=rows, transcript="".join(r["text"] for r in rows)
    )
    result = resolve_spine_evidence(assembled, raw, plan, rows)["highlights"][0]
    assert "CEO" in result["text"] and "我我" not in result["text"]
    assert "但不能改变这个决定" in result["text"]
    assert result["source_evidence"]["units"][0]["text"] == source
    assert "嗯" in result["source_quote"] and "我我" in result["source_quote"]
    assert len(result["source_evidence"]["display_cleanup"]["edits"]) == 3
    assert "cleanup_edits" not in result and "punctuation_edits" not in result


def test_new_highlight_prompt_keeps_source_and_display_responsibilities_separate():
    prompt = get_prompt(
        "episode.knowledge.highlights.edit",
        "episode-knowledge-highlights-edit-v3-audited-speech-cleanup",
    )
    rendered = prompt.render(items_json='[{"source":"完整原文"}]', language_instructions="English")
    assert "完整原文" in rendered.user
    assert "cleanup_edits" in rendered.system and "occurrence" in rendered.system
    assert "不删实词" in rendered.system


def test_readable_quote_audits_tokens_and_avoids_model_authored_patch_anchors():
    source = (
        "So I think you can pay lip service and say that you care, "
        "or, you know, you can be like, you know, we actually care."
    )
    display = (
        "So I think you can pay lip service and say that you care, or you can be: we actually care."
    )
    text, audit = validate_highlight_display(source, display)
    assert text == display and len(audit) == 3
    assert {e["kind"] for e in audit} == {"filler"}
    source = "当时公司的 CE O 说，嗯，我我只能解释规则，但不能改变决定。"
    display = "当时公司的 CEO 说，我只能解释规则，但不能改变决定。"
    assert validate_highlight_display(source, display)[0] == display


@pytest.mark.parametrize(
    ("source", "display"),
    [
        ("We might only help 3.5% of people, not everyone.", "We help 3.5% of people, everyone."),
        ("I think this kind of makes the work easier.", "This makes the work easier."),
        ("It costs 3.5 dollars, not 35 dollars.", "It costs 35 dollars, not 35 dollars."),
        ("We could make this work, but it takes time.", "We could make this work."),
        (
            "This part costs three three dollars, they said.",
            "This part costs three dollars, they said.",
        ),
        ("大家说不不，这项事情不能做。", "大家说不，这项事情不能做。"),
    ],
)
def test_readable_display_rejects_semantic_rewriting(source, display):
    with pytest.raises(ValueError):
        validate_highlight_display(source, display)


def test_readable_display_v4_roundtrip_and_cache_preserve_source_quote():
    source = "Another point. We, you know, may need to, to wait for approval. Next point."
    item = {
        "id": "highlights/0",
        "kind": "highlights",
        "source": [{"source_index": 0, "text": source}],
        "draft": {"quote": source, "reason": "A limit."},
    }
    raw = {
        "edits": [
            {
                "id": item["id"],
                "source_indices": [0],
                "content": {
                    "quote_start": "We, you know, may",
                    "quote_end": "wait for approval",
                    "display_quote": "We may need to wait for approval.",
                    "reason": "A limit.",
                },
            }
        ]
    }
    checked = validate_reading_edits(raw, [item])
    assert validate_reading_edits(checked, [item]) == checked
    result = render_highlight_quote(checked["edits"][0]["content"], [{"text": source}])
    assert result["text"] == "We may need to wait for approval."
    assert "you know" in result["source_quote"]
    assert result["display_span"][0]["start_character"] == source.index("We")


def test_quote_anchors_use_explicit_source_rows_without_neighbor_ambiguity():
    first = "Using these models to improve infrastructure is a form of recursive self-improvement."
    item = {
        "id": "highlights/0", "kind": "highlights",
        "source": [{"source_index": 7, "text": first},
                   {"source_index": 8, "text": "Another form of recursive self-improvement."}],
        "draft": {"quote": first, "reason": "An application."},
    }
    edit = {"id": item["id"], "source_indices": [7], "content": {
        "quote_start": "Using these models", "quote_end": "form of recursive self-improvement",
        "display_quote": first, "reason": "An application.",
    }}
    checked = validate_reading_edits({"edits": [edit]}, [item])
    assert checked["edits"][0]["content"]["quote"] == first
    edit["source_indices"] = [7, 8]
    with pytest.raises(ValueError, match="uniquely"):
        validate_reading_edits({"edits": [edit]}, [item])


def test_display_removes_chinese_hesitation_without_removing_conditions():
    original = "哎呀，你做得再漂亮，它也可能只是一个摆设啊。"
    display = "你做得再漂亮，它也可能只是一个摆设。"
    text, audit = validate_highlight_display(original, display)
    assert text == display
    assert [e["source"] for e in audit] == [["哎", "呀"], ["啊"]]
    with pytest.raises(ValueError):
        validate_highlight_display(original, display.replace("可能", ""))


def test_sentence_options_do_not_join_independent_following_explanations():
    rows = [{"source_index": 0, "text":
             "Good products solve a real problem. More decoration cannot replace useful work."}]
    options = highlight_quote_candidates(rows, sentences_only=True)
    assert {o["text"] for o in options} == {
        "Good products solve a real problem.", "More decoration cannot replace useful work.",
    }


def test_extended_context_is_for_highlights_only_and_keeps_original_text():
    rows = [{"text": f"完整来源{i}。"} for i in range(30)]
    draft = {"mindmap": {"children": []}, "qa": [], "keywords": [],
             "takeaways": [{"text": "正文", "source_indices": [15]}],
             "highlights": [{"quote": "原句", "reason": "价值", "source_indices": [15]}]}
    items = reading_edit_items(draft, {"chapters": []}, rows, extended_highlight_context=True)
    assert [r["source_index"] for r in items[0]["source"]] == list(range(13, 18))
    assert [r["source_index"] for r in items[1]["source"]] == list(range(3, 28))
    assert [r["text"] for r in items[1]["source"]] == [r["text"] for r in rows[3:28]]


def test_highlight_can_select_named_complete_sentence_elsewhere_in_original_topic():
    rows = [{"text": f"背景{i}。"} for i in range(50)]
    rows[10]["text"] = "这家公司的旧产品需要人工配置。"
    rows[11]["text"] = "新界面会按使用者的需要调整功能。"
    rows[35]["text"] = "它会适应你。"
    plan = {"chapters": [{"title": "界面", "preview": "交互", "start_source_index": 0,
                           "end_source_index": 49, "topics": [{"title": "适配",
                           "start_source_index": 0, "end_source_index": 49}]}]}
    draft = {"mindmap": {"children": [{"children": [{"children": []}]}]},
             "takeaways": [], "qa": [], "keywords": [],
             "highlights": [{"quote": "它会适应你。", "reason": "交互原则",
                              "source_indices": [35]}]}
    item = reading_edit_items(draft, plan, rows, extended_highlight_context=True)[-1]
    assert [r["source_index"] for r in item["source"]] == list(range(50))
    output = {"edits": [{"id": "highlights/0", "source_reading": "新界面按用户需要适配",
                          "changes": [], "source_indices": [10, 11], "content": {
                              "quote_start": "新界面会按使用者", "quote_end": "需要调整功能。",
                              "punctuation_edits": [], "reason": "交互原则"}}]}
    checked = validate_reading_edits(output, [item])
    assert checked["edits"][0]["content"]["quote"] == rows[11]["text"]
    assert checked["edits"][0]["source_indices"] == [10, 11]


def test_faithful_display_resolves_subject_without_changing_original_location_or_units():
    rows, plan, draft = deepcopy(SEGMENTS), editorial_plan(), reading_output()
    rows[0]["text"] = "这里讨论的是一个为新手设计的编辑器。"
    rows[1]["text"] = "另一个问题。它那个它可能让新手少做几次选择，但还没有完成测试。下个话题。"
    quote = "它那个它可能让新手少做几次选择，但还没有完成测试。"
    display = "这个编辑器可能让新手少做几次选择，但尚未完成测试。"
    draft["highlights"] = [{"quote": quote, "reason": "交互取舍", "source_indices": [0, 1]}]
    before = deepcopy(rows)
    item = next(i for i in reading_edit_items(draft, plan, rows) if i["kind"] == "highlights")
    response = {"edits": [{"id": item["id"], "source_indices": [0, 1], "content": {
        "quote": quote, "display_quote": display, "reason": "交互取舍",
    }}]}
    checked = validate_reading_edits(response, [item], faithful_highlight_display=True)
    assert validate_reading_edits(
        checked, [item], faithful_highlight_display=True,
    ) == checked
    edited, _ = apply_reading_edits(draft, plan, checked["edits"])
    raw = materialize_reading_output(edited, rows)
    assembled = assemble_spine_output(
        raw, plan, episode_title="测试", segments=rows, transcript="".join(r["text"] for r in rows),
    )
    result = resolve_spine_evidence(assembled, raw, plan, rows)["highlights"][0]
    evidence = result["source_evidence"]
    assert result["text"] == display
    assert result["source_quote"] == quote[:-1]
    assert result["start_seconds"] == rows[1]["start_seconds"]
    assert [u["text"] for u in evidence["units"]] == [r["text"] for r in rows[:2]]
    span = evidence["display_span"][0]
    assert span["unit_index"] == 1
    assert rows[1]["text"][span["start_character"]:span["end_character"]] == quote[:-1]
    assert evidence["display_rendition"] == {
        "version": "highlight-faithful-display-v1", "kind": "faithful_edit",
        "input_quote": quote, "text": display,
        "context_units": [{"text": r["text"], "start_seconds": r["start_seconds"],
                           "source_segment_ids": [r["id"]]} for r in rows],
    }
    assert "display_cleanup" not in evidence
    assert not {"quote", "display_quote", "display_mode", "display_context_indices"} & result.keys()
    assert rows == before and "display_mode" not in response["edits"][0]["content"]


def test_faithful_display_requires_new_contract_and_still_rejects_invented_source():
    quote = "It, well, it may help new users, but we have not tested it yet."
    item = {"id": "highlights/0", "kind": "highlights",
            "source": [{"source_index": 0, "text": "We are discussing an editor. " + quote}],
            "draft": {"quote": quote, "reason": "Limits of the design."}}
    response = {"edits": [{"id": item["id"], "source_indices": [0], "content": {
        "quote": quote,
        "display_quote": "The editor may help new users, but it has not yet been tested.",
        "reason": "Limits of the design.",
    }}]}
    with pytest.raises(ValueError, match="changes source words"):
        validate_reading_edits(response, [item])
    checked = validate_reading_edits(response, [item], faithful_highlight_display=True)
    with pytest.raises(ValueError, match="content fields"):
        validate_reading_edits(checked, [item])
    response["edits"][0]["content"]["quote"] = "It has been tested by every new user."
    with pytest.raises(ValueError, match="contiguous"):
        validate_reading_edits(response, [item], faithful_highlight_display=True)


def test_deterministic_display_cleans_stutters_but_keeps_semantic_qualifiers():
    source = "所以最大的感受就是就是无力，我我除了解释规则，我没有办法做其他的事情。"
    assert clean_selected_highlight_display(source) == (
        "所以最大的感受就是无力，我除了解释规则，我没有办法做其他的事情。"
    )
    source = "We, you know, might need to, to wait for 3.5% more capacity, not less."
    assert clean_selected_highlight_display(source) == (
        "We might need to wait for 3.5% more capacity, not less."
    )
    assert clean_selected_highlight_display("那家公司的 CE O 说，嗯，需要一些耐心。") == (
        "那家公司的 CEO 说，需要一些耐心。"
    )
    assert clean_selected_highlight_display("我只能解释规则；嗯，无法做更多事情。”") == (
        "我只能解释规则；无法做更多事情。"
    )
    for unchanged in (
        "You know the answer, but I do not.",
        "I think it is kind of like a bicycle.",
        "The UK AI industry may need more resources.",
        "人人都需要慢慢来，不不，不是现在，33个人。",
    ):
        assert clean_selected_highlight_display(unchanged) == unchanged
