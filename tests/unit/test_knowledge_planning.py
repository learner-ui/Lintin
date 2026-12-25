from copy import deepcopy

import pytest

from podcast_news_lab.episodes.knowledge_planning import (
    PlannedKnowledgeGeneration,
    validate_content_outline,
    validate_plan,
    validate_source_content_outline,
)


@pytest.mark.parametrize("index", [-1, 1, True, "0", 0.2])
def test_plan_rejects_guessed_or_non_integer_anchor_indexes(index):
    with pytest.raises(ValueError, match="anchor index"):
        validate_plan(
            {"chapters": [{"title": "Topic", "anchor_index": index, "topics": ["Subtopic"]}]},
            [{"start_seconds": 12.345}],
        )


def test_plan_copies_real_precision_and_does_not_mutate_response():
    output = {"chapters": [{"title": "Topic", "anchor_index": 0, "topics": ["Subtopic"]}]}
    before = deepcopy(output)
    plan = validate_plan(output, [{"start_seconds": 12.345}])
    assert output == before
    assert plan["chapters"][0]["start_seconds"] == 12.345


def test_content_outline_is_normalized_to_the_visible_shared_contract():
    output = {
        "outline": [
            {
                "title": "Topic",
                "anchor_index": 0,
                "preview": "A complete preview.",
                "topics": [
                    {"title": "Subtopic", "focus": "The source-backed scope of this topic."}
                ],
            }
        ]
    }
    plan = validate_content_outline(output, [{"start_seconds": 12.345}])
    assert plan == {
        "outline": [
            {
                "title": "Topic",
                "start_seconds": 12.345,
                "preview": "A complete preview.",
                "topics": [
                    {
                        "title": "Subtopic",
                        "focus": "The source-backed scope of this topic.",
                        "start_seconds": None,
                    }
                ],
            }
        ]
    }


@pytest.mark.parametrize(
    "change",
    [
        {"preview": ""},
        {"topics": [{"title": "Subtopic", "focus": ""}]},
        {"topics": [{"title": "Subtopic", "focus": "Focus", "anchor_index": 3}]},
    ],
)
def test_content_outline_rejects_incomplete_or_unsupported_evidence(change):
    chapter = {
        "title": "Topic",
        "anchor_index": 0,
        "preview": "A complete preview.",
        "topics": [{"title": "Subtopic", "focus": "Focus"}],
    }
    chapter.update(change)
    with pytest.raises(ValueError):
        validate_content_outline({"outline": [chapter]}, [{"start_seconds": 12.345}])


@pytest.mark.parametrize("changed", [False, True])
def test_planning_expansion_is_locked_and_both_calls_use_audit_port(changed):
    calls = []

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {"chapters": [{"title": "Topic", "anchor_index": 0, "topics": ["Subtopic"]}]}
        else:
            output = {
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Changed" if changed else "Topic",
                            "timestamp": 12.345,
                            "children": [{"name": "Subtopic", "children": ["A fact"]}],
                        }
                    ],
                }
            }
        return {"run_id": "plan-run", "output": kwargs["output_validator"](output)}

    stage = PlannedKnowledgeGeneration(run, "Source-only transcript")
    args = dict(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[
            {
                "transcript_language": "en",
                "transcript_anchors": [{"text": "Source-only transcript", "start_seconds": 12.345}],
            }
        ],
    )
    if changed:
        with pytest.raises(ValueError, match="frozen chapter"):
            stage(**args)
    else:
        assert stage(**args)["output"]["mindmap"]["children"][0]["name"] == "Topic"
    assert len(calls) == 2
    assert all(call["episode_id"] == 5 and call["provider_id"] == 7 for call in calls)
    assert calls[1]["citations"][0]["chapter_plan_run_id"] == "plan-run"
    assert "locked_chapter_plan" in calls[1]["user"]


def test_outline_first_generation_locks_visible_preview_and_every_topic():
    calls = []

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "anchor_index": 0,
                        "preview": "Canonical visible preview.",
                        "topics": [{"title": "Subtopic", "focus": "Source scope."}],
                    }
                ]
            }
        else:
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "start_seconds": 12.345,
                        "preview": "Canonical visible preview.",
                    }
                ],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "kind": "chapter",
                            "name": "Topic",
                            "timestamp": 12.345,
                            "children": [
                                {"name": "Subtopic", "children": [{"name": "A fact"}]}
                            ],
                        }
                    ],
                },
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    stage = PlannedKnowledgeGeneration(run, "Source-only transcript", outline_first=True)
    result = stage(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[
            {
                "transcript_language": "en",
                "transcript_anchors": [{"text": "Source-only transcript", "start_seconds": 12.345}],
            }
        ],
    )
    assert result["output"]["outline"][0]["preview"] == "Canonical visible preview."
    assert len(calls) == 2
    assert calls[0]["prompt_version"] == "episode-chapter-outline-v2"
    assert calls[1]["prompt_version"] == "episode-knowledge-v20-outline-first"
    assert "locked_content_outline" in calls[1]["user"]


def test_experiment_refuses_map_path_instead_of_silently_skipping_full_coverage():
    with pytest.raises(ValueError, match="full-input"):
        PlannedKnowledgeGeneration(lambda **kwargs: {}, "source")(task="knowledge.map")


def test_source_content_outline_freezes_real_boundaries_and_topic_sources():
    anchors = [
        {"segment_id": "s1", "start_seconds": 12.345, "text": "第一段真实来源内容。"},
        {"segment_id": "s2", "start_seconds": 48.5, "text": "第二段真实来源内容。"},
    ]
    output = {
        "outline": [
            {
                "title": "第一主题",
                "source_segment_id": "s1",
                "boundary_evidence": "第一段真实来源内容",
                "preview": "覆盖第一段来源。",
                "topics": [
                    {
                        "title": "第一子题",
                        "focus": "第一段中的具体事实。",
                        "source_segment_ids": ["s1"],
                    }
                ],
            },
            {
                "title": "第二主题",
                "source_segment_id": "s2",
                "boundary_evidence": "第二段真实来源内容",
                "preview": "覆盖第二段来源。",
                "topics": [
                    {
                        "title": "第二子题",
                        "focus": "第二段中的具体事实。",
                        "source_segment_ids": ["s2"],
                    }
                ],
            },
        ]
    }
    plan = validate_source_content_outline(output, anchors)
    assert plan["outline"][0]["start_seconds"] == 12.345
    assert plan["outline"][1]["topics"][0]["source_segment_ids"] == ["s2"]
    assert "anchor_index" not in plan["outline"][0]


def test_source_evidence_planning_locks_outline_and_fact_provenance():
    calls = []
    anchors = [
        {"segment_id": "s1", "start_seconds": 12.345, "text": "第一段真实来源内容。"},
    ]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                        "preview": "Canonical visible preview.",
                        "topics": [
                            {
                                "title": "Subtopic",
                                "focus": "Source scope.",
                                "source_segment_ids": ["s1"],
                            }
                        ],
                    }
                ]
            }
        else:
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "start_seconds": 12.345,
                        "preview": "Canonical visible preview.",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                    }
                ],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "kind": "chapter",
                            "name": "Topic",
                            "timestamp": 12.345,
                            "source_segment_id": "s1",
                            "boundary_evidence": "第一段真实来源内容",
                            "children": [
                                {
                                    "name": "Subtopic",
                                    "source_segment_ids": ["s1"],
                                    "children": [
                                        {"name": "A fact", "source_segment_ids": ["s1"]}
                                    ],
                                }
                            ],
                        }
                    ],
                },
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run, "第一段真实来源内容。", outline_first=True, source_evidence=True
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
    )
    assert result["output"]["mindmap"]["children"][0]["source_segment_id"] == "s1"
    assert len(calls) == 2
    assert calls[0]["prompt_version"] == "episode-chapter-outline-v3-source-evidence"
    assert calls[1]["prompt_version"] == "episode-knowledge-v21-source-evidence"


def test_source_evidence_v4_selects_topic_split_prompt_versions():
    calls = []
    anchors = [{"segment_id": "s1", "start_seconds": 12.345, "text": "第一段真实来源内容。"}]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                        "preview": "Preview",
                        "topics": [
                            {
                                "title": "Subtopic",
                                "focus": "Source scope.",
                                "source_segment_ids": ["s1"],
                            }
                        ],
                    }
                ]
            }
        else:
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "start_seconds": 12.345,
                        "preview": "Preview",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                    }
                ],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "kind": "chapter",
                            "name": "Topic",
                            "timestamp": 12.345,
                            "source_segment_id": "s1",
                            "boundary_evidence": "第一段真实来源内容",
                            "children": [
                                {
                                    "name": "Subtopic",
                                    "source_segment_ids": ["s1"],
                                    "children": [
                                        {"name": "A fact", "source_segment_ids": ["s1"]}
                                    ],
                                }
                            ],
                        }
                    ],
                },
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    PlannedKnowledgeGeneration(
        run,
        "第一段真实来源内容。",
        outline_first=True,
        source_evidence=True,
        source_evidence_v3=True,
        source_evidence_v4=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
    )

    assert calls[0]["prompt_version"] == "episode-chapter-outline-v6-source-evidence-coverage"
    assert calls[1]["prompt_version"] == "episode-knowledge-v24-source-evidence-coverage-schema"


def test_source_evidence_v5_accepts_direct_evidence_in_locked_contiguous_span():
    calls = []
    anchors = [
        {"segment_id": "s1", "start_seconds": 1.0, "text": "第一段真实来源内容。"},
        {"segment_id": "s2", "start_seconds": 2.0, "text": "中间事实。"},
        {"segment_id": "s3", "start_seconds": 3.0, "text": "第三段。"},
    ]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                        "preview": "Preview",
                        "topics": [
                            {
                                "title": "Subtopic",
                                "focus": "Source scope.",
                                "source_segment_ids": ["s1", "s3"],
                            }
                        ],
                    }
                ]
            }
        else:
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "start_seconds": 1.0,
                        "preview": "Preview",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                    }
                ],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "kind": "chapter",
                            "name": "Topic",
                            "timestamp": 1.0,
                            "source_segment_id": "s1",
                            "boundary_evidence": "第一段真实来源内容",
                            "children": [
                                {
                                    "name": "Subtopic",
                                    "source_segment_ids": ["s1", "s3"],
                                    "children": [
                                        {"name": "A fact", "source_segment_ids": ["s2"]}
                                    ],
                                }
                            ],
                        }
                    ],
                },
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    PlannedKnowledgeGeneration(
        run,
        "第一段真实来源内容。中间事实。第三段。",
        outline_first=True,
        source_evidence=True,
        source_evidence_v3=True,
        source_evidence_v4=True,
        source_evidence_v5=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
    )

    assert calls[0]["prompt_version"] == "episode-chapter-outline-v7-source-evidence-atomic-units"
    assert calls[1]["prompt_version"] == "episode-knowledge-v25-source-evidence-atomic-units"


def test_source_evidence_v6_requires_atomic_candidate_before_use():
    with pytest.raises(ValueError, match="atomic-unit"):
        PlannedKnowledgeGeneration(
            lambda **_kwargs: {},
            "source",
            outline_first=True,
            source_evidence=True,
            source_evidence_v6=True,
        )
    with pytest.raises(ValueError, match="source-catalog"):
        PlannedKnowledgeGeneration(
            lambda **_kwargs: {},
            "source",
            outline_first=True,
            source_evidence=True,
            source_evidence_v7=True,
        )


def test_source_evidence_v7_derives_boundaries_and_assembles_identity_deterministically():
    calls = []
    anchors = [
        {
            "segment_id": "s1",
            "start_seconds": 12.345,
            "text": "原始 片段 一 的 真实 内容。",
        },
        {
            "segment_id": "s2",
            "start_seconds": 48.5,
            "text": "原始 片段 二 的 真实 内容。",
        },
    ]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "source_segment_id": "s1",
                        "preview": "Preview",
                        "topics": [
                            {
                                "title": "Subtopic",
                                "focus": "Source scope.",
                                "source_segment_ids": ["s1"],
                            }
                        ],
                    }
                ]
            }
        else:
            output = {
                "summary": "Summary",
                "takeaways": [],
                "outline": [],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Model changed chapter",
                            "timestamp": 999,
                            "source_segment_id": "wrong",
                            "children": [
                                {
                                    "title": "Model used title field",
                                    "source_segment_ids": ["wrong"],
                                    "children": [
                                        {"name": "A fact", "source_segment_ids": ["s1"]}
                                    ],
                                }
                            ],
                        }
                    ],
                },
                "keywords": [],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "原始片段一的真实内容。",
        outline_first=True,
        source_evidence=True,
        source_evidence_v2=True,
        source_evidence_v3=True,
        source_evidence_v4=True,
        source_evidence_v5=True,
        source_evidence_v6=True,
        source_evidence_v7=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
    )

    assert calls[0]["prompt_version"] == "episode-chapter-outline-v9-deterministic-assembly"
    assert calls[1]["prompt_version"] == "episode-knowledge-v27-deterministic-assembly"
    chapter = result["output"]["mindmap"]["children"][0]
    topic = chapter["children"][0]
    assert result["output"]["outline"][0]["boundary_evidence"] == anchors[0]["text"]
    assert chapter["name"] == "Topic"
    assert chapter["timestamp"] == 12.345
    assert topic["name"] == "Subtopic"
    assert topic["source_segment_ids"] == ["s1"]


def test_source_evidence_v6_uses_one_complete_catalog_without_legacy_duplication():
    calls = []
    anchors = [{"segment_id": "s1", "start_seconds": 12.345, "text": "第一段真实来源内容。"}]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                        "preview": "Preview",
                        "topics": [
                            {
                                "title": "Subtopic",
                                "focus": "Source scope.",
                                "source_segment_ids": ["s1"],
                            }
                        ],
                    }
                ]
            }
        else:
            output = {
                "outline": [
                    {
                        "title": "Topic",
                        "start_seconds": 12.345,
                        "preview": "Preview",
                        "source_segment_id": "s1",
                        "boundary_evidence": "第一段真实来源内容",
                    }
                ],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "kind": "chapter",
                            "name": "Topic",
                            "timestamp": 12.345,
                            "source_segment_id": "s1",
                            "boundary_evidence": "第一段真实来源内容",
                            "children": [
                                {
                                    "name": "Subtopic",
                                    "source_segment_ids": ["s1"],
                                    "children": [
                                        {"name": "A fact", "source_segment_ids": ["s1"]}
                                    ],
                                }
                            ],
                        }
                    ],
                },
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    PlannedKnowledgeGeneration(
        run,
        "第一段真实来源内容。",
        outline_first=True,
        source_evidence=True,
        source_evidence_v2=True,
        source_evidence_v3=True,
        source_evidence_v4=True,
        source_evidence_v5=True,
        source_evidence_v6=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "zh", "transcript_anchors": anchors}],
    )

    assert calls[0]["prompt_version"] == "episode-chapter-outline-v8-source-catalog"
    assert calls[1]["prompt_version"] == "episode-knowledge-v26-source-catalog"
    assert '"transcript_anchors":' in calls[0]["user"]
    assert '"planning_anchors":' not in calls[0]["user"]


@pytest.mark.parametrize(
    "change",
    [
        {"source_segment_id": "fake"},
        {"boundary_evidence": "模型编造的边界证据内容"},
        {
            "topics": [
                {"title": "Subtopic", "focus": "Source scope.", "source_segment_ids": ["fake"]}
            ]
        },
    ],
)
def test_source_evidence_planning_rejects_forged_source_fields(change):
    chapter = {
        "title": "Topic",
        "source_segment_id": "s1",
        "boundary_evidence": "第一段真实来源内容",
        "preview": "Preview",
        "topics": [{"title": "Subtopic", "focus": "Source scope.", "source_segment_ids": ["s1"]}],
    }
    chapter.update(change)
    with pytest.raises(ValueError):
        validate_source_content_outline(
            {"outline": [chapter]},
            [{"segment_id": "s1", "start_seconds": 1, "text": "第一段真实来源内容。"}],
        )


def _v8_anchors():
    return [
        {
            "segment_id": f"s{index}",
            "start_seconds": float(index),
            "text": f"这是第 {index} 个来源片段，包含足够长的可核对正文。",
        }
        for index in range(1, 5)
    ]


def _v8_stage_output(*, chapter_index=0, topic_index=0, fact=None):
    return {
        "summary": "Summary",
        "takeaways": [],
        "outline": [],
        "mindmap": {
            "name": "Root",
            "children": [
                {
                    "name": "Model chapter",
                    "chapter_index": chapter_index,
                    "children": [
                        {
                            "name": "Model topic",
                            "topic_index": topic_index,
                            "children": [
                                fact
                                or {
                                    "name": "A source-grounded fact",
                                    "source_segment_id": "s3",
                                }
                            ],
                        }
                    ],
                }
            ],
        },
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }


def test_source_evidence_v8_normalizes_singular_ids_and_keeps_ranges_compact():
    calls = []
    anchors = _v8_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_segment_id": "s1",
                        "preview": "Canonical preview",
                        "topics": [
                            {
                                "title": "Locked topic",
                                "focus": "The topic scope",
                                "source_segment_id": "s2",
                                "source_segment_range": {
                                    "start_segment_id": "s2",
                                    "end_segment_id": "s4",
                                },
                            }
                        ],
                    }
                ]
            }
        else:
            output = _v8_stage_output()
            output.pop("outline")
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "source transcript",
        outline_first=True,
        source_evidence=True,
        source_evidence_v2=True,
        source_evidence_v3=True,
        source_evidence_v4=True,
        source_evidence_v5=True,
        source_evidence_v6=True,
        source_evidence_v7=True,
        source_evidence_v8=True,
    )(
        task="knowledge",
            episode_id=5,
            provider_id=7,
            output_validator=lambda output: output,
            citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
        )

    assert calls[0]["prompt_version"] == "episode-chapter-outline-v10-compact-source-ranges"
    assert calls[1]["prompt_version"] == "episode-knowledge-v28-compact-source-ranges"
    plan = result["output"]["outline"][0]["topics"][0]
    fact = result["output"]["mindmap"]["children"][0]["children"][0]["children"][0]
    assert plan["source_segment_ids"] == ["s2"]
    assert plan["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s4",
    }
    assert fact["source_segment_ids"] == ["s3"]
    assert "source_segment_id" not in fact
    assert "source_segment_range" not in fact


@pytest.mark.parametrize(
    "mutate,match",
    [
        (lambda output: output["mindmap"]["children"][0].update(chapter_index=1), "chapter index"),
        (
            lambda output: output["mindmap"]["children"][0].update(chapter_index=True),
            "chapter index",
        ),
        (
            lambda output: output["mindmap"]["children"][0]["children"][0].update(topic_index=1),
            "topic index",
        ),
        (
            lambda output: output["mindmap"]["children"][0]["children"][0].update(topic_index=True),
            "topic index",
        ),
        (
            lambda output: output["mindmap"]["children"][0]["children"][0].update(
                children=[{"name": "Nested", "source_segment_id": "s3", "children": []}]
            ),
            "leaf objects",
        ),
        (
            lambda output: output["mindmap"]["children"][0]["children"][0].update(
                children=[{"name": "Outside", "source_segment_id": "s1"}]
            ),
            "outside its locked topic",
        ),
        (
            lambda output: output["mindmap"]["children"][0]["children"][0].update(
                children=[
                    {
                        "name": "Outside range",
                        "source_segment_range": {
                            "start_segment_id": "s1",
                            "end_segment_id": "s1",
                        },
                    }
                ]
            ),
            "outside its locked topic",
        ),
    ],
)
def test_source_evidence_v8_rejects_swapped_blocks_nested_facts_and_outside_ranges(
    mutate, match
):
    anchors = _v8_anchors()

    def run(**kwargs):
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_segment_id": "s1",
                        "preview": "Canonical preview",
                        "topics": [
                            {
                                "title": "Locked topic",
                                "focus": "The topic scope",
                                "source_segment_ids": ["s2"],
                                "source_segment_range": {
                                    "start_segment_id": "s2",
                                    "end_segment_id": "s4",
                                },
                            }
                        ],
                    }
                ]
            }
        else:
            output = _v8_stage_output()
            mutate(output)
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    stage = PlannedKnowledgeGeneration(
        run,
        "source transcript",
        outline_first=True,
        source_evidence=True,
        source_evidence_v2=True,
        source_evidence_v3=True,
        source_evidence_v4=True,
        source_evidence_v5=True,
        source_evidence_v6=True,
        source_evidence_v7=True,
        source_evidence_v8=True,
    )
    with pytest.raises(ValueError, match=match):
        stage(
            task="knowledge",
            episode_id=5,
            provider_id=7,
            output_validator=lambda output: output,
        citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
    )


def test_source_evidence_v8_fills_range_endpoints_when_no_representative_ids_are_given():
    plan = validate_source_content_outline(
        {
            "outline": [
                {
                    "title": "Locked chapter",
                    "source_segment_id": "s1",
                    "preview": "Canonical preview",
                    "topics": [
                        {
                            "title": "Locked topic",
                            "focus": "The topic scope",
                            "source_segment_range": {
                                "start_segment_id": "s2",
                                "end_segment_id": "s4",
                            },
                        }
                    ],
                }
            ]
        },
        _v8_anchors(),
        derive_boundary_evidence=True,
        compact_references=True,
    )
    topic = plan["outline"][0]["topics"][0]
    assert topic["source_segment_ids"] == ["s2", "s4"]
    assert topic["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s4",
    }
    assert topic["topic_index"] == 0


def test_source_evidence_v8_rejects_topic_ranges_that_cross_the_next_chapter():
    anchors = _v8_anchors()
    with pytest.raises(ValueError, match="cross a chapter boundary"):
        validate_source_content_outline(
            {
                "outline": [
                    {
                        "title": "First chapter",
                        "source_segment_id": "s1",
                        "preview": "First preview",
                        "topics": [
                            {
                                "title": "First topic",
                                "focus": "First scope",
                                "source_segment_range": {
                                    "start_segment_id": "s2",
                                    "end_segment_id": "s4",
                                },
                            }
                        ],
                    },
                    {
                        "title": "Second chapter",
                        "source_segment_id": "s4",
                        "preview": "Second preview",
                        "topics": [
                            {
                                "title": "Second topic",
                                "focus": "Second scope",
                                "source_segment_id": "s4",
                            }
                        ],
                    },
                ]
            },
            anchors,
            derive_boundary_evidence=True,
            compact_references=True,
        )


def test_source_evidence_v9_derives_ordered_ranges_before_fact_expansion():
    calls = []
    anchors = _v8_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_segment_id": "s1",
                        "preview": "Canonical preview",
                        "topics": [
                            {
                                "title": "First topic",
                                "focus": "First scope",
                                "source_segment_id": "s2",
                            },
                            {
                                "title": "Second topic",
                                "focus": "Second scope",
                                "source_segment_id": "s4",
                            },
                        ],
                    }
                ]
            }
        else:
            output = {
                "summary": "Summary",
                "takeaways": [],
                "outline": [],
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Model chapter",
                            "chapter_index": 0,
                            "children": [
                                {
                                    "name": "Model first",
                                    "topic_index": 0,
                                    "children": [
                                        {"name": "First fact", "source_segment_id": "s2"}
                                    ],
                                },
                                {
                                    "name": "Model second",
                                    "topic_index": 1,
                                    "children": [
                                        {"name": "Second fact", "source_segment_id": "s4"}
                                    ],
                                },
                            ],
                        }
                    ],
                },
                "keywords": [],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "source transcript",
        source_evidence_v9=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
    )

    topics = result["output"]["outline"][0]["topics"]
    assert topics[0]["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s3",
    }
    assert topics[1]["source_segment_range"] == {
        "start_segment_id": "s4",
        "end_segment_id": "s4",
    }
    assert calls[0]["prompt_version"] == "episode-chapter-outline-v11-ordered-source-boundaries"
    assert calls[1]["prompt_version"] == "episode-knowledge-v29-ordered-source-boundaries"


def test_ordered_source_boundaries_derive_compact_topic_ranges_from_starts():
    anchors = _v8_anchors()
    plan = validate_source_content_outline(
        {
            "outline": [
                {
                    "title": "First chapter",
                    "source_segment_id": "s1",
                    "preview": "First preview",
                    "topics": [
                        {
                            "title": "First topic",
                            "focus": "First scope",
                            "source_segment_id": "s2",
                        },
                        {
                            "title": "Second topic",
                            "focus": "Second scope",
                            "source_segment_id": "s4",
                        },
                    ],
                }
            ]
        },
        anchors,
        derive_boundary_evidence=True,
        compact_references=True,
        ordered_topic_boundaries=True,
    )

    topics = plan["outline"][0]["topics"]
    assert topics == [
        {
            "title": "First topic",
            "focus": "First scope",
            "source_segment_ids": ["s2"],
            "topic_index": 0,
            "source_segment_range": {
                "start_segment_id": "s2",
                "end_segment_id": "s3",
            },
        },
        {
            "title": "Second topic",
            "focus": "Second scope",
            "source_segment_ids": ["s4"],
            "topic_index": 1,
            "source_segment_range": {
                "start_segment_id": "s4",
                "end_segment_id": "s4",
            },
        },
    ]


@pytest.mark.parametrize(
    "topics,match",
    [
        (
            [
                {"title": "First", "focus": "Scope", "source_segment_id": "s3"},
                {"title": "Second", "focus": "Scope", "source_segment_id": "s2"},
            ],
            "source transcript order",
        ),
        (
            [
                {
                    "title": "First",
                    "focus": "Scope",
                    "source_segment_id": "s2",
                    "source_segment_range": {"start_segment_id": "s2", "end_segment_id": "s3"},
                }
            ],
            "exactly one source_segment_id",
        ),
    ],
)
def test_ordered_source_boundaries_reject_invalid_topic_starts(topics, match):
    with pytest.raises(ValueError, match=match):
        validate_source_content_outline(
            {
                "outline": [
                    {
                        "title": "First chapter",
                        "source_segment_id": "s1",
                        "preview": "First preview",
                        "topics": topics,
                    }
                ]
            },
            _v8_anchors(),
            derive_boundary_evidence=True,
            compact_references=True,
            ordered_topic_boundaries=True,
        )


def test_ordered_source_boundaries_reject_topic_start_after_next_chapter_boundary():
    with pytest.raises(ValueError, match="chapter boundary"):
        validate_source_content_outline(
            {
                "outline": [
                    {
                        "title": "First chapter",
                        "source_segment_id": "s1",
                        "preview": "First preview",
                        "topics": [
                            {
                                "title": "First topic",
                                "focus": "First scope",
                                "source_segment_id": "s4",
                            }
                        ],
                    },
                    {
                        "title": "Second chapter",
                        "source_segment_id": "s3",
                        "preview": "Second preview",
                        "topics": [
                            {
                                "title": "Second topic",
                                "focus": "Second scope",
                                "source_segment_id": "s3",
                            }
                        ],
                    },
                ]
            },
            _v8_anchors(),
            derive_boundary_evidence=True,
            compact_references=True,
            ordered_topic_boundaries=True,
        )
