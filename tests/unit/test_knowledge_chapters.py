from copy import deepcopy

import pytest

from podcast_news_lab.episodes.knowledge_chapters import (
    expand_source_segment_range,
    indexed_source_catalog,
    is_boundary_candidate,
    project_knowledge_chapters,
    resolve_indexed_source_index,
    source_boundary_evidence,
    source_fragment_index,
    source_time_anchors,
    source_transcript_anchors,
    transcript_anchors,
    validate_boundary_evidence,
    validate_chapter_identity,
    validate_compact_source_segment_refs,
    validate_indexed_source_indices,
    validate_source_segment_ids,
    validate_source_segment_range,
)


def sample():
    return {
        "outline": [{"title": "News", "start_seconds": 0, "preview": "News preview"}],
        "mindmap": {
            "name": "Episode",
            "children": [{"name": "News", "timestamp": 0, "children": ["Fact"]}],
        },
    }


def three_level_sample():
    return {
        "outline": [{"title": "News", "start_seconds": 0, "preview": "News preview"}],
        "mindmap": {
            "name": "Episode",
            "children": [
                {
                    "name": "News",
                    "kind": "chapter",
                    "timestamp": 0,
                    "children": [
                        {"name": "Market", "children": ["Prices changed"]},
                    ],
                }
            ],
        },
    }


def test_strict_validation_accepts_chapter_topic_fact_tree():
    source = three_level_sample()
    assert validate_chapter_identity(source, require_three_level=True) == source


def test_strict_validation_rejects_chapter_direct_fact_leaf():
    with pytest.raises(ValueError, match="named topic"):
        validate_chapter_identity(sample(), require_three_level=True)


def test_strict_validation_rejects_topic_without_fact():
    source = three_level_sample()
    source["mindmap"]["children"][0]["children"][0]["children"] = []
    with pytest.raises(ValueError, match="contain facts"):
        validate_chapter_identity(source, require_three_level=True)


def test_strict_validation_rejects_nested_topic_after_fact_level():
    source = three_level_sample()
    source["mindmap"]["children"][0]["children"][0]["children"] = [
        {"name": "Nested", "children": ["Fact"]}
    ]
    with pytest.raises(ValueError, match="leaf"):
        validate_chapter_identity(source, require_three_level=True)


def test_projection_preserves_saved_output_and_never_guesses_preview_or_time():
    source = sample()
    source["outline"][0].update(title="Unrelated", start_seconds=99)
    source["mindmap"]["children"][0]["timestamp"] = None
    before = deepcopy(source)
    result = project_knowledge_chapters(source)
    assert source == before
    assert result["outline"] == [
        {"title": "News", "start_seconds": None, "preview": "Fact", "source_outline_index": None}
    ]
    assert result["mindmap"] == source["mindmap"]
    assert project_knowledge_chapters(result) == result


def test_projection_reuses_only_an_unambiguous_preview():
    source = sample()
    projected = project_knowledge_chapters(source)
    assert projected["mindmap"] == source["mindmap"]
    assert projected["outline"] == [{**source["outline"][0], "source_outline_index": 0}]
    source["outline"][0]["title"] = "Legacy spelling"
    assert project_knowledge_chapters(source)["outline"][0]["preview"] == "News preview"
    source["outline"].append({"title": "Other", "start_seconds": 0, "preview": "Wrong"})
    assert project_knowledge_chapters(source)["outline"][0]["preview"] == "Fact"


@pytest.mark.parametrize(
    "change",
    [
        {"title": "Different"},
        {"start_seconds": 12},
        {"group": "Part 1"},
        {"preview": None},
    ],
)
def test_validation_rejects_a_second_chapter_plan(change):
    source = sample()
    source["outline"][0].update(change)
    with pytest.raises(ValueError):
        validate_chapter_identity(source)


def test_grouped_long_episode_preserves_every_chapter_and_order():
    source = sample()
    chapters = [
        {"name": f"Chapter {index}", "timestamp": index * 100, "children": ["Authored fact"]}
        for index in range(15)
    ]
    source["mindmap"]["children"] = [
        {"name": "Part 1", "kind": "group", "timestamp": 0, "children": chapters}
    ]
    source["outline"] = [
        {
            "title": chapter["name"],
            "start_seconds": chapter["timestamp"],
            "group": "Part 1",
            "preview": "Preview",
        }
        for chapter in chapters
    ]
    assert validate_chapter_identity(source) == source
    result = project_knowledge_chapters(source)
    assert len(result["outline"]) == 15
    assert result["mindmap"]["children"][0]["timestamp"] == 0
    result["outline"].reverse()
    with pytest.raises(ValueError):
        validate_chapter_identity(result)


@pytest.mark.parametrize("timestamp", [-1, float("nan"), float("inf"), True, "00:10"])
def test_validation_rejects_invalid_timestamps(timestamp):
    source = sample()
    source["outline"][0]["start_seconds"] = timestamp
    source["mindmap"]["children"][0]["timestamp"] = timestamp
    with pytest.raises(ValueError):
        validate_chapter_identity(source)


def test_validation_accepts_unknown_time_and_rejects_missing_chapter():
    source = sample()
    source["outline"][0]["start_seconds"] = None
    source["mindmap"]["children"][0]["timestamp"] = None
    assert validate_chapter_identity(source) == source
    source["outline"] = []
    with pytest.raises(ValueError, match="counts"):
        validate_chapter_identity(source)


def test_real_source_anchors_are_bounded_and_do_not_invent_headingless_times():
    segments = [
        {"text": f"Source sentence number {index}.", "start_seconds": index * 3}
        for index in range(1000)
    ]
    text = "\n".join(item["text"] for item in segments)
    anchors = transcript_anchors(segments, text)
    assert len(anchors) <= 200
    assert anchors[0]["start_seconds"] == 0
    assert anchors[-1]["start_seconds"] > 2900
    assert transcript_anchors(segments, "Different corrected source.") == []
    with pytest.raises(ValueError, match="source anchor"):
        validate_chapter_identity(sample(), allowed_times={99})


def test_anchors_ignore_asr_spacing_but_return_exact_corrected_source():
    text = "美团最近重新回归盈利轨道。增长 14%，并实现盈利。"
    segments = [{"text": "美 团 最 近 重 新 回 归 盈 利 轨 道。", "start_seconds": 109.81}]
    assert transcript_anchors(segments, text) == [
        {"text": "美团最近重新回归盈利轨道。", "start_seconds": 109.81}
    ]


def test_anchors_preserve_stable_segment_ids_when_available():
    text = "第一段来源内容。第二段来源内容。"
    segments = [
        {"id": "seg-1", "text": "第一段来源内容。", "start_seconds": 1.25},
        {"segment_id": "seg-2", "text": "第二段来源内容。", "start_seconds": 4.5},
    ]
    assert transcript_anchors(segments, text) == [
        {"segment_id": "seg-1", "text": "第一段来源内容。", "start_seconds": 1.25},
        {"segment_id": "seg-2", "text": "第二段来源内容。", "start_seconds": 4.5},
    ]


def test_source_anchors_retain_every_timed_segment_even_when_corrected_text_differs():
    segments = [
        {
            "id": f"seg-{index}",
            "text": f"原始片段 {index} 含有可核对的来源内容。",
            "start_seconds": float(index),
            "end_seconds": float(index) + 0.5,
        }
        for index in range(250)
    ]
    anchors = source_transcript_anchors(segments, "只保留第一段的不同校订文本。")

    assert len(anchors) == len(segments)
    assert [item["segment_id"] for item in anchors] == [item["id"] for item in segments]
    assert "source_text" in anchors[-1]
    evidence = "原始片段 249 含有"
    assert validate_boundary_evidence(evidence, "seg-249", anchors) == evidence
    assert source_boundary_evidence(anchors[-1]) == anchors[-1]["source_text"]


def test_source_time_anchors_keep_a_complete_non_filler_time_catalog():
    segments = [
        {"text": "嗯。", "start_seconds": 0},
        {"text": "这是可以核对的正文来源。", "start_seconds": 1.25},
        {"text": "第二个正文来源内容。", "start_seconds": 4.5},
    ]

    assert source_time_anchors(segments) == [
        {"start_seconds": 1.25, "text": "这是可以核对的正文来源。"},
        {"start_seconds": 4.5, "text": "第二个正文来源内容。"},
    ]


def test_source_boundary_evidence_rejects_fragments_too_short_for_audit():
    with pytest.raises(ValueError, match="boundary evidence"):
        source_boundary_evidence({"text": "嗯。", "source_text": "嗯。"})


def test_source_fragment_contract_rejects_duplicate_or_unknown_evidence():
    anchors = [
        {"segment_id": "s1", "start_seconds": 1, "text": "第一段真实来源内容。"},
        {"segment_id": "s2", "start_seconds": 2, "text": "第二段真实来源内容。"},
    ]
    assert source_fragment_index(anchors)["s1"]["start_seconds"] == 1
    assert validate_source_segment_ids(["s1", "s2"], anchors, field="topic") == ["s1", "s2"]
    assert validate_boundary_evidence("第一段真实来源内容", "s1", anchors) == "第一段真实来源内容"
    with pytest.raises(ValueError, match="unique"):
        validate_source_segment_ids(["s1", "s1"], anchors, field="topic")
    with pytest.raises(ValueError, match="not supplied"):
        validate_source_segment_ids(["fake"], anchors, field="topic")
    with pytest.raises(ValueError, match="contiguous"):
        validate_boundary_evidence("第一段第二段混合证据", "s1", anchors)
    with pytest.raises(ValueError, match="unique"):
        source_fragment_index([*anchors, {**anchors[0], "text": "重复"}])


def test_indexed_catalog_excludes_filler_and_resolves_by_server_order():
    anchors = [
        {"segment_id": "filler", "start_seconds": 1, "text": "好。"},
        {"segment_id": "first", "start_seconds": 2, "text": "第一条有信息的正文内容。"},
        {"segment_id": "second", "start_seconds": 3, "text": "第二条有信息的正文内容。"},
    ]
    assert not is_boundary_candidate(anchors[0])
    catalog = indexed_source_catalog(anchors)
    assert [item["source_index"] for item in catalog] == [0, 1]
    assert [item["start_seconds"] for item in catalog] == [2, 3]
    assert resolve_indexed_source_index(1, anchors, catalog, field="topic") == "second"
    assert validate_indexed_source_indices(
        [0, 1], anchors, catalog, field="fact source_indices"
    ) == ["first", "second"]


@pytest.mark.parametrize("value", [True, -1, 2, 1.0, "1"])
def test_indexed_source_index_rejects_out_of_range_or_non_integer(value):
    anchors = [
        {"segment_id": "s1", "start_seconds": 1, "text": "第一条有信息的正文内容。"},
        {"segment_id": "s2", "start_seconds": 2, "text": "第二条有信息的正文内容。"},
    ]
    catalog = indexed_source_catalog(anchors)
    with pytest.raises(ValueError, match="in-range integer"):
        resolve_indexed_source_index(value, anchors, catalog, field="chapter")


def test_indexed_source_indices_reject_duplicates_and_tampered_catalog():
    anchors = [
        {"segment_id": "s1", "start_seconds": 1, "text": "第一条有信息的正文内容。"},
        {"segment_id": "s2", "start_seconds": 2, "text": "第二条有信息的正文内容。"},
    ]
    catalog = indexed_source_catalog(anchors)
    with pytest.raises(ValueError, match="unique"):
        validate_indexed_source_indices([0, 0], anchors, catalog, field="fact source_indices")
    tampered = [dict(catalog[0], text="被改写的目录内容"), catalog[1]]
    with pytest.raises(ValueError, match="does not match"):
        resolve_indexed_source_index(0, anchors, tampered, field="chapter")


def test_compact_source_refs_expand_an_inclusive_catalog_span_without_serializing_it():
    anchors = [
        {
            "segment_id": f"s{index}",
            "start_seconds": index,
            "text": f"来源片段 {index} 内容足够长。",
        }
        for index in range(1, 6)
    ]

    ids, segment_range, expanded = validate_compact_source_segment_refs(
        ["s2", "s4"],
        {"start_segment_id": "s2", "end_segment_id": "s4"},
        anchors,
        field="topic source_segment_ids",
    )

    assert ids == ["s2", "s4"]
    assert segment_range == {"start_segment_id": "s2", "end_segment_id": "s4"}
    assert expanded == ["s2", "s3", "s4"]
    assert expand_source_segment_range(segment_range, anchors, field="topic") == expanded


@pytest.mark.parametrize(
    "segment_range,match",
    [
        ({"start_segment_id": "s4", "end_segment_id": "s2"}, "order"),
        ({"start_segment_id": "s2", "end_segment_id": "missing"}, "not supplied"),
    ],
)
def test_source_segment_range_rejects_invalid_catalog_boundaries(segment_range, match):
    anchors = [
        {
            "segment_id": f"s{index}",
            "start_seconds": index,
            "text": f"来源片段 {index} 内容足够长。",
        }
        for index in range(1, 5)
    ]
    with pytest.raises(ValueError, match=match):
        validate_source_segment_range(segment_range, anchors, field="topic range")


def test_compact_source_refs_accept_one_legacy_singular_id_but_reject_ids_outside_range():
    anchors = [
        {
            "segment_id": f"s{index}",
            "start_seconds": index,
            "text": f"来源片段 {index} 内容足够长。",
        }
        for index in range(1, 5)
    ]
    ids, segment_range, expanded = validate_compact_source_segment_refs(
        None,
        {"start_segment_id": "s2", "end_segment_id": "s3"},
        anchors,
        field="topic source_segment_ids",
        singular_value="s2",
    )
    assert ids == ["s2"]
    assert segment_range == {"start_segment_id": "s2", "end_segment_id": "s3"}
    assert expanded == ["s2", "s3"]

    with pytest.raises(ValueError, match="inside"):
        validate_compact_source_segment_refs(
            ["s1"],
            {"start_segment_id": "s2", "end_segment_id": "s3"},
            anchors,
            field="topic source_segment_ids",
        )


def test_compact_source_refs_keep_old_bounded_id_contract_and_bound_expansion():
    anchors = [
        {
            "segment_id": f"s{index}",
            "start_seconds": index,
            "text": f"来源片段 {index} 内容足够长。",
        }
        for index in range(1, 8)
    ]
    with pytest.raises(ValueError, match="bounded source span"):
        validate_compact_source_segment_refs(
            ["s1"],
            {"start_segment_id": "s1", "end_segment_id": "s7"},
            anchors,
            field="topic source_segment_ids",
            maximum_range_span=4,
        )
    with pytest.raises(ValueError, match="0-2"):
        validate_compact_source_segment_refs(
            ["s1", "s2", "s3"],
            None,
            anchors,
            field="topic source_segment_ids",
            maximum=2,
        )


@pytest.mark.parametrize(
    "text",
    [
        "公司收入增长15亿元，并实现盈利。",
        "公司收入增长1.5亿元，并实现盈利。公司收入增长1.5亿元，并实现盈利。",
        "公司利润增长1.5亿元，并实现盈利。",
    ],
)
def test_anchors_do_not_merge_numbers_replace_metrics_or_guess_repeated_passages(text):
    segments = [{"text": "公司收入增长1.5亿元，并实现盈利。", "start_seconds": 109.81}]
    assert transcript_anchors(segments, text) == []


@pytest.mark.parametrize(
    "children",
    [None, {}, [3], [""], [{"name": "Fact", "children": {}}], [{"name": "Part", "kind": "group"}]],
)
def test_validation_rejects_malformed_nested_facts(children):
    source = sample()
    source["mindmap"]["children"][0]["children"] = children
    with pytest.raises(ValueError):
        validate_chapter_identity(source)


def test_validation_rejects_bool_outline_timestamp_and_empty_part():
    source = sample()
    source["outline"][0]["start_seconds"] = False
    with pytest.raises(ValueError):
        validate_chapter_identity(source)
    source["outline"] = []
    source["mindmap"]["children"] = [{"name": "Part", "kind": "group", "children": []}]
    with pytest.raises(ValueError):
        validate_chapter_identity(source)
