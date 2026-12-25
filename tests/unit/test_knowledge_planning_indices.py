"""Indexed and namespaced source protocols for planned knowledge experiments."""

import json

import pytest

import podcast_news_lab.episodes.knowledge_planning as knowledge_planning_module
from podcast_news_lab.episodes.knowledge_planning import (
    PlannedKnowledgeGeneration,
    _indexed_expansion_plan,
    _resolve_indexed_facts,
    validate_editorial_indexed_source_content_outline_v17,
    validate_indexed_source_content_outline,
)


def _indexed_anchors():
    return [
        {"segment_id": "s1", "start_seconds": 1, "text": "Chapter opening source content."},
        {"segment_id": "s2", "start_seconds": 2, "text": "First topic source content."},
        {"segment_id": "s3", "start_seconds": 3, "text": "Second topic source content."},
        {"segment_id": "s4", "start_seconds": 4, "text": "Final topic source content."},
    ]


def test_v17_explicit_support_range_extends_topic_window_within_chapter():
    anchors = _indexed_anchors()
    plan = validate_editorial_indexed_source_content_outline_v17(
        {
            "outline": [
                {
                    "title": "Concrete chapter",
                    "source_index": 0,
                    "preview": "Canonical preview.",
                    "chapter_role": "core_question",
                    "boundary_basis": "episode_start",
                    "boundary_reason": "The episode opens with this central question.",
                    "topics": [
                        {
                            "title": "First topic",
                            "focus": "First scope.",
                            "source_index": 1,
                            "support_source_range": {
                                "start_source_index": 1,
                                "end_source_index": 2,
                            },
                        },
                        {
                            "title": "Second topic",
                            "focus": "Second scope.",
                            "source_index": 3,
                            "support_source_range": {
                                "start_source_index": 3,
                                "end_source_index": 3,
                            },
                        },
                    ],
                }
            ]
        },
        anchors,
    )

    first = plan["outline"][0]["topics"][0]
    assert first["source_segment_ids"] == ["s2"]
    assert first["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s3",
    }
    assert first["topic_boundary_segment_id"] == "s2"
    assert first["support_source_segment_range"] == first["source_segment_range"]

    expansion = _indexed_expansion_plan(
        plan,
        anchors,
        global_window_indices=True,
        namespaced_source_tokens=True,
        explicit_support_ranges=True,
    )
    first_window = expansion["outline"][0]["topics"][0]["source_window"]
    assert [row["start_seconds"] for row in first_window] == [2, 3]
    assert first["support_source_segment_range"]["end_segment_id"] == "s3"


@pytest.mark.parametrize(
    "support,match",
    [
        (
            {"start_source_index": 2, "end_source_index": 2},
            "must start at its topic boundary",
        ),
        (
            {"start_source_index": 1, "end_source_index": 4},
            "in-range integer source index",
        ),
    ],
)
def test_v17_rejects_invalid_explicit_support_ranges(support, match):
    anchors = _indexed_anchors()
    with pytest.raises(ValueError, match=match):
        validate_editorial_indexed_source_content_outline_v17(
            {
                "outline": [
                    {
                        "title": "Concrete chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "chapter_role": "core_question",
                        "boundary_basis": "episode_start",
                        "boundary_reason": "The episode opens with this central question.",
                        "topics": [
                            {
                                "title": "First topic",
                                "focus": "First scope.",
                                "source_index": 1,
                                "support_source_range": support,
                            },
                            {
                                "title": "Second topic",
                                "focus": "Second scope.",
                                "source_index": 3,
                                "support_source_range": {
                                    "start_source_index": 3,
                                    "end_source_index": 3,
                                },
                            },
                        ],
                    }
                ]
            },
            anchors,
        )


def test_v17_v49_pipeline_uses_declared_support_window_and_hides_internal_fields():
    calls = []
    anchors = [
        {
            "segment_id": "s1",
            "start_seconds": 1,
            "text": "Chapter opening source content.",
        },
        {
            "segment_id": "s2",
            "start_seconds": 2,
            "text": "First topic source content establishes the initial change.",
        },
        {
            "segment_id": "s3",
            "start_seconds": 3,
            "text": "First topic source content adds the resulting consequence.",
        },
        {
            "segment_id": "s4",
            "start_seconds": 4,
            "text": "Second topic source content describes a separate conclusion.",
        },
    ]
    complete_segments = [
        {
            "id": anchor["segment_id"],
            "start_seconds": anchor["start_seconds"],
            "text": anchor["text"],
        }
        for anchor in anchors
    ]

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Concrete chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "chapter_role": "core_question",
                        "boundary_basis": "episode_start",
                        "boundary_reason": "The episode opens with this central question.",
                        "topics": [
                            {
                                "title": "First topic",
                                "focus": "The initial change and its consequence.",
                                "source_index": 1,
                                "support_source_range": {
                                    "start_source_index": 1,
                                    "end_source_index": 2,
                                },
                            },
                            {
                                "title": "Second topic",
                                "focus": "A separate conclusion.",
                                "source_index": 3,
                                "support_source_range": {
                                    "start_source_index": 3,
                                    "end_source_index": 3,
                                },
                            },
                        ],
                    }
                ]
            }
            run_id = "plan-run"
        else:
            payload = json.loads(
                kwargs["user"].split("<locked_content_outline>\n")[1]
                .split("\n</locked_content_outline>")[0]
            )
            first_rows = payload["outline"][0]["topics"][0]["source_window"]
            second_rows = payload["outline"][0]["topics"][1]["source_window"]
            assert [row["start_seconds"] for row in first_rows] == [2]
            assert "resulting consequence" in first_rows[0]["text"]
            assert [row["start_seconds"] for row in second_rows] == [4]
            assert all(
                "support_source_segment_range" not in topic
                for topic in payload["outline"][0]["topics"]
            )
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
                                        {
                                            "name": "Combined fact",
                                                "source_indices": [first_rows[0]["source_index"]],
                                        }
                                    ],
                                },
                                {
                                    "name": "Model second",
                                    "topic_index": 1,
                                    "children": [
                                        {
                                            "name": "Second fact",
                                            "source_indices": [second_rows[0]["source_index"]],
                                        }
                                    ],
                                },
                            ],
                        }
                    ],
                },
                "keywords": [
                    {
                        "keyword": "term",
                        "explanation": "A supplied term.",
                        "source_indices": [payload["global_evidence_window"][0]["source_index"]],
                    }
                ],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
            run_id = "expansion-run"
        return {"run_id": run_id, "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "UNIQUE-FULL-TRANSCRIPT",
        source_evidence_v15=True,
        complete_source_segments=complete_segments,
        output_token_evidence_v6=True,
        editorial_plan_v17=True,
        evidence_budget_v2=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[
            {
                "episode_id": 5,
                "transcript_language": "en",
                "transcript_anchors": anchors,
            }
        ],
    )

    assert [call["prompt_version"] for call in calls] == [
        "episode-chapter-outline-v17-editorial-support-ranges",
        "episode-knowledge-v49-editorial-support-evidence",
    ]
    result_topic = result["output"]["outline"][0]["topics"][0]
    assert result_topic["source_segment_ids"] == ["s2"]
    assert result_topic["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s3",
    }
    assert "support_source_segment_range" not in result_topic


def test_v30_resolves_model_indices_and_hides_persistent_ids_from_both_prompts():
    calls = []
    anchors = _indexed_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "First topic", "focus": "First scope.", "source_index": 1},
                            {"title": "Second topic", "focus": "Second scope.", "source_index": 3},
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
                            "children": [
                                {
                                    "name": "Model first",
                                    "children": [{"name": "First fact", "source_indices": [1]}],
                                },
                                {
                                    "name": "Model second",
                                    "children": [{"name": "Second fact", "source_indices": [0]}],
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

    result = PlannedKnowledgeGeneration(run, "source transcript", source_evidence_v10=True)(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
    )

    chapter = result["output"]["mindmap"]["children"][0]
    assert chapter["source_segment_id"] == "s1"
    assert chapter["children"][0]["source_segment_ids"] == ["s2"]
    assert chapter["children"][0]["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s3",
    }
    assert chapter["children"][0]["children"][0]["source_segment_ids"] == ["s3"]
    assert chapter["children"][1]["source_segment_ids"] == ["s4"]
    assert calls[0]["prompt_version"] == "episode-chapter-outline-v12-source-index-boundaries"
    assert calls[1]["prompt_version"] == "episode-knowledge-v30-indexed-topic-windows"
    assert all("s1" not in call["system"] and "s1" not in call["user"] for call in calls)


def test_v30_rejects_a_fact_index_outside_its_locked_local_topic_window():
    anchors = _indexed_anchors()

    def run(**kwargs):
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "First", "focus": "Scope.", "source_index": 1},
                            {"title": "Second", "focus": "Scope.", "source_index": 2},
                        ],
                    }
                ]
            }
        else:
            output = {
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Chapter",
                            "chapter_index": 0,
                            "children": [
                                {
                                    "name": "First",
                                    "topic_index": 0,
                                    "children": [{"name": "Bad", "source_indices": [1]}],
                                },
                                {
                                    "name": "Second",
                                    "topic_index": 1,
                                    "children": [{"name": "Good", "source_indices": [0]}],
                                },
                            ],
                        }
                    ],
                }
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    with pytest.raises(ValueError, match="outside its local topic window"):
        PlannedKnowledgeGeneration(run, "source transcript", source_evidence_v10=True)(
            task="knowledge",
            episode_id=5,
            provider_id=7,
            output_validator=lambda output: output,
            citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
        )


def test_v31_expansion_omits_the_duplicated_full_transcript():
    calls = []
    anchors = _indexed_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "Topic", "focus": "Scope.", "source_index": 1}
                        ],
                    }
                ]
            }
        else:
            output = {
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Model chapter",
                            "children": [
                                {
                                    "name": "Model topic",
                                    "children": [
                                        {"name": "Fact", "source_indices": [1]}
                                    ],
                                }
                            ],
                        }
                    ],
                }
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    PlannedKnowledgeGeneration(
        run, "UNIQUE-FULL-TRANSCRIPT", source_evidence_v11=True
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
    )

    assert "UNIQUE-FULL-TRANSCRIPT" in calls[0]["user"]
    assert "UNIQUE-FULL-TRANSCRIPT" not in calls[1]["user"]
    assert calls[1]["prompt_version"] == "episode-knowledge-v31-window-only-expansion"


@pytest.mark.parametrize(
    "v2,expected_version", [(False, "episode-knowledge-v41-token-evidence"),
                             (True, "episode-knowledge-v42-bounded-token-evidence")]
)
def test_token_evidence_resolves_before_indexed_fact_assembly(v2, expected_version):
    calls = []
    anchors = _indexed_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "First topic", "focus": "First scope.", "source_index": 1},
                            {"title": "Second topic", "focus": "Second scope.", "source_index": 3},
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
                                        {
                                            "name": "First fact",
                                            "source_indices": ["c00t00s000"],
                                        }
                                    ],
                                },
                                {
                                    "name": "Model second",
                                    "topic_index": 1,
                                    "children": [
                                        {
                                            "name": "Second fact",
                                            "source_indices": ["c00t01s000"],
                                        }
                                    ],
                                },
                            ],
                        }
                    ],
                },
                "keywords": [
                    {
                        "keyword": "content",
                        "explanation": "A supplied term.",
                        "source_indices": ["c00t01s000"],
                        "start_seconds": 999,
                    }
                ],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    complete_segments = [
        {
            "id": anchor["segment_id"],
            "start_seconds": anchor["start_seconds"],
            "text": anchor["text"],
        }
        for anchor in anchors
    ]
    result = PlannedKnowledgeGeneration(
        run,
        "UNIQUE-FULL-TRANSCRIPT",
        source_evidence_v15=True,
        complete_source_segments=complete_segments,
        output_token_evidence=True,
        output_token_evidence_v2=v2,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[
            {
                "episode_id": 5,
                "transcript_language": "en",
                "transcript_anchors": anchors,
            }
        ],
    )

    fact = result["output"]["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_quote"] == (
        anchors[1]["text"]
        if not v2
        else f'{anchors[1]["text"]} {anchors[2]["text"]}'
    )
    assert fact["source_segment_ids"] == (["s2"] if not v2 else ["s2", "s3"])
    assert result["output"]["keywords"][0]["source_quote"] == anchors[3]["text"]
    assert result["output"]["keywords"][0]["start_seconds"] == anchors[3]["start_seconds"]
    assert calls[1]["prompt_version"] == expected_version
    payload = json.loads(
        calls[1]["user"].split("<locked_content_outline>\n")[1]
        .split("\n</locked_content_outline>")[0]
    )
    assert payload["outline"][0]["topics"][0]["source_window"][0]["source_index"] == (
        "c00t00s000"
    )
    if v2:
        assert payload["outline"][0]["topics"][0]["allowed_source_indices"] == [
            "c00t00s000",
        ]
        assert "_source_segment_ids" not in payload["outline"][0]["topics"][0]["source_window"][0]


def test_v43_compact_tokens_bypass_legacy_index_resolver_and_restore_ranges(monkeypatch):
    calls = []
    anchors = [
        {
            "segment_id": "s1",
            "start_seconds": 1.0,
            "text": "Chapter opening source content.",
            "source_text": "Chapter opening source content.",
        },
        {
            "segment_id": "s2",
            "start_seconds": 2.0,
            "text": (
                "First topic evidence establishes the operating mechanism and the measured effect. "
                * 5
            ).strip(),
        },
        {
            "segment_id": "s3",
            "start_seconds": 3.0,
            "text": (
                "First topic evidence adds the limiting condition and the resulting consequence. "
                * 5
            ).strip(),
        },
        {
            "segment_id": "s4",
            "start_seconds": 4.0,
            "text": (
                "Second topic evidence describes a separate conclusion and its practical "
                "implication. "
                * 3
            ).strip(),
        },
    ]
    for anchor in anchors:
        anchor["source_text"] = anchor["text"]
    complete_segments = [
        {
            "id": anchor["segment_id"],
            "start_seconds": anchor["start_seconds"],
            "text": anchor["text"],
        }
        for anchor in anchors
    ]

    monkeypatch.setattr(
        knowledge_planning_module,
        "_resolve_indexed_facts",
        lambda *_args, **_kwargs: pytest.fail("v43 must bypass the legacy index resolver"),
    )

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "First topic", "focus": "First scope.", "source_index": 1},
                            {"title": "Second topic", "focus": "Second scope.", "source_index": 3},
                        ],
                    }
                ]
            }
            run_id = "plan-run"
        else:
            payload = json.loads(
                kwargs["user"].split("<locked_content_outline>\n")[1]
                .split("\n</locked_content_outline>")[0]
            )
            topic_rows = payload["outline"][0]["topics"][0]["source_window"]
            global_rows = payload["global_evidence_window"]
            assert len(topic_rows) >= 2
            assert all(set(row) == {"source_index", "start_seconds", "text"} for row in topic_rows)
            assert all("owner_topic" in row for row in global_rows)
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
                                        {
                                            "name": "Combined fact",
                                            "source_indices": [
                                                topic_rows[0]["source_index"],
                                                topic_rows[-1]["source_index"],
                                            ],
                                        }
                                    ],
                                },
                                {
                                    "name": "Model second",
                                    "topic_index": 1,
                                    "children": [
                                        {
                                            "name": "Second fact",
                                            "source_indices": [
                                                payload["outline"][0]["topics"][1]["source_window"][0][
                                                    "source_index"
                                                ]
                                            ],
                                        }
                                    ],
                                },
                            ],
                        }
                    ],
                },
                "keywords": [
                    {
                        "keyword": "term",
                        "explanation": "Definition.",
                        "source_indices": [global_rows[0]["source_index"]],
                    }
                ],
                "highlights": [],
                "qa": [],
                "coverage": [],
            }
            run_id = "expansion-run"
        return {"run_id": run_id, "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "UNIQUE-FULL-TRANSCRIPT",
        source_evidence_v15=True,
        complete_source_segments=complete_segments,
        output_token_evidence_v3=True,
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[
            {
                "episode_id": 5,
                "transcript_language": "en",
                "transcript_anchors": anchors,
            }
        ],
    )

    assert [call["prompt_version"] for call in calls] == [
        "episode-chapter-outline-v13-editorial-coverage",
        "episode-knowledge-v43-compact-evidence-units",
    ]
    assert "UNIQUE-FULL-TRANSCRIPT" not in calls[1]["user"]
    fact = result["output"]["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_segment_ids"] == ["s2"]
    assert fact["source_segment_range"] == {
        "start_segment_id": "s2",
        "end_segment_id": "s3",
    }
    assert result["output"]["keywords"][0]["start_seconds"] == 2.0


def test_v12_uses_editorial_coverage_versions_and_bounded_expansion():
    calls = []
    anchors = _indexed_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "Topic", "focus": "Scope.", "source_index": 1}
                        ],
                    }
                ]
            }
        else:
            output = {
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Model chapter",
                            "children": [
                                {
                                    "name": "Model topic",
                                    "children": [
                                        {"name": "Fact", "source_indices": [1]}
                                    ],
                                }
                            ],
                        }
                    ],
                }
            }
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    PlannedKnowledgeGeneration(
        run, "UNIQUE-FULL-TRANSCRIPT", source_evidence_v12=True
    )(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[{"transcript_language": "en", "transcript_anchors": anchors}],
    )

    assert calls[0]["prompt_version"] == "episode-chapter-outline-v13-editorial-coverage"
    assert calls[1]["prompt_version"] == "episode-knowledge-v35-editorial-window-expansion"
    assert "UNIQUE-FULL-TRANSCRIPT" not in calls[1]["user"]


@pytest.mark.parametrize(
    "flag,version,first_indices,second_indices",
    [
        ("source_evidence_v13", "episode-knowledge-v36-global-topic-windows", [2], [3]),
        ("source_evidence_v14", "episode-knowledge-v37-explicit-topic-allowlists", [2], [3]),
        (
            "source_evidence_v15", "episode-knowledge-v38-namespaced-topic-source-tokens",
            ["c00t00s001"], ["c00t01s000"],
        ),
        (
            "complete_source_text", "episode-knowledge-v39-complete-source-text",
            ["c00t00s001"], ["c00t01s000"],
        ),
    ],
)
def test_indexed_candidates_select_and_execute_their_exact_protocol(
    flag, version, first_indices, second_indices
):
    calls = []
    anchors = _indexed_anchors()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "Canonical preview.",
                        "topics": [
                            {"title": "First", "focus": "First scope.", "source_index": 1},
                            {"title": "Second", "focus": "Second scope.", "source_index": 3},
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
                                        {"name": "First fact", "source_indices": first_indices}
                                    ],
                                },
                                {
                                    "name": "Model second",
                                    "topic_index": 1,
                                    "children": [
                                        {"name": "Second fact", "source_indices": second_indices}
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

    options = {flag: True} if flag != "complete_source_text" else {
        "source_evidence_v15": True,
        "complete_source_segments": [
            {"id": a["segment_id"], "start_seconds": a["start_seconds"],
             "text": a["text"] + " Exact final words."} for a in anchors
        ],
    }
    result = PlannedKnowledgeGeneration(run, "UNIQUE-FULL-TRANSCRIPT", **options)(
        task="knowledge",
        episode_id=5,
        provider_id=7,
        output_validator=lambda output: output,
        citations=[
            {
                "episode_id": 5,
                "transcript_language": "en",
                "transcript_anchors": anchors,
                "source_time_anchors": [{"start_seconds": 1, "text": "extra"}],
            }
        ],
    )

    chapter = result["output"]["mindmap"]["children"][0]
    assert chapter["children"][0]["children"][0]["source_segment_ids"] == ["s3"]
    assert chapter["children"][1]["children"][0]["source_segment_ids"] == ["s4"]
    assert calls[0]["prompt_version"] == "episode-chapter-outline-v13-editorial-coverage"
    assert calls[1]["prompt_version"] == version
    assert "transcript_anchors" not in calls[1]["user"]
    assert "source_time_anchors" not in calls[1]["user"]
    assert "UNIQUE-FULL-TRANSCRIPT" not in calls[1]["user"]
    payload = json.loads(
        calls[1]["user"].split("<locked_content_outline>\n")[1]
        .split("\n</locked_content_outline>")[0]
    )
    topics = payload["outline"][0]["topics"]
    if flag == "complete_source_text":
        assert topics[0]["source_window"][0]["text"].endswith(" Exact final words.")
    for topic, used in zip(topics, [first_indices, second_indices], strict=True):
        assert topic["allowed_source_indices"] == [
            item["source_index"] for item in topic["source_window"]
        ]
        assert set(used).issubset(topic["allowed_source_indices"])
        assert "source_segment_ids" not in topic

    plan = calls[0]["output_validator"](
        {
            "outline": [
                {
                    "title": "Locked chapter",
                    "source_index": 0,
                    "preview": "Canonical preview.",
                    "topics": [
                        {"title": "First", "focus": "First scope.", "source_index": 1},
                        {"title": "Second", "focus": "Second scope.", "source_index": 3},
                    ],
                }
            ]
        }
    )
    with pytest.raises(ValueError, match="outside its local topic window"):
        _resolve_indexed_facts(
            {
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Chapter",
                            "children": [
                                {
                                    "name": "First",
                                    "children": [{"name": "Bad", "source_indices": [3]}],
                                },
                                {
                                    "name": "Second",
                                    "children": [{"name": "Good", "source_indices": [3]}],
                                },
                            ],
                        }
                    ],
                }
            },
            plan,
            anchors,
            global_window_indices=True,
        )


def test_v15_uses_topic_namespaced_tokens_and_maps_them_to_real_segments():
    anchors = _indexed_anchors()
    plan = validate_indexed_source_content_outline(
        {
            "outline": [
                {
                    "title": "Locked chapter",
                    "source_index": 0,
                    "preview": "Canonical preview.",
                    "topics": [
                        {"title": "First", "focus": "First scope.", "source_index": 1},
                        {"title": "Second", "focus": "Second scope.", "source_index": 3},
                    ],
                }
            ]
        },
        anchors,
    )
    expansion_plan = _indexed_expansion_plan(
        plan,
        anchors,
        global_window_indices=True,
        namespaced_source_tokens=True,
    )
    first_topic = expansion_plan["outline"][0]["topics"][0]
    second_topic = expansion_plan["outline"][0]["topics"][1]
    assert [item["source_index"] for item in first_topic["source_window"]] == [
        "c00t00s000",
        "c00t00s001",
    ]
    assert first_topic["allowed_source_indices"] == [
        item["source_index"] for item in first_topic["source_window"]
    ]
    assert second_topic["allowed_source_indices"] == ["c00t01s000"]

    resolved = _resolve_indexed_facts(
        {
            "mindmap": {
                "name": "Root",
                "children": [
                    {
                        "name": "Chapter",
                        "chapter_index": 0,
                        "children": [
                            {
                                "name": "First",
                                "topic_index": 0,
                                "children": [
                                    {"name": "Fact", "source_indices": ["c00t00s001"]}
                                ],
                            },
                            {
                                "name": "Second",
                                "topic_index": 1,
                                "children": [
                                    {"name": "Fact", "source_indices": ["c00t01s000"]}
                                ],
                            },
                        ],
                    }
                ],
            }
        },
        plan,
        anchors,
        global_window_indices=True,
        namespaced_source_tokens=True,
    )
    topics = resolved["mindmap"]["children"][0]["children"]
    assert topics[0]["children"][0]["source_segment_ids"] == ["s3"]
    assert topics[1]["children"][0]["source_segment_ids"] == ["s4"]


@pytest.mark.parametrize("source_index", [1, "c00t01s000", "c99t99s999"])
def test_v15_rejects_non_current_topic_tokens(source_index):
    anchors = _indexed_anchors()
    plan = validate_indexed_source_content_outline(
        {
            "outline": [
                {
                    "title": "Locked chapter",
                    "source_index": 0,
                    "preview": "Canonical preview.",
                    "topics": [
                        {"title": "First", "focus": "First scope.", "source_index": 1},
                        {"title": "Second", "focus": "Second scope.", "source_index": 3},
                    ],
                }
            ]
        },
        anchors,
    )
    with pytest.raises(
        ValueError, match="outside its local topic window|unique local source indices"
    ):
        _resolve_indexed_facts(
            {
                "mindmap": {
                    "name": "Root",
                    "children": [
                        {
                            "name": "Chapter",
                            "children": [
                                {
                                    "name": "First",
                                    "children": [
                                        {"name": "Bad", "source_indices": [source_index]}
                                    ],
                                },
                                {
                                    "name": "Second",
                                    "children": [
                                        {"name": "Good", "source_indices": ["c00t01s000"]}
                                    ],
                                },
                            ],
                        }
                    ],
                }
            },
            plan,
            anchors,
            global_window_indices=True,
            namespaced_source_tokens=True,
        )
