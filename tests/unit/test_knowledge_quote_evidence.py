import pytest

from podcast_news_lab.episodes.knowledge_quote_evidence import (
    match_quote,
    quote_expansion_payload,
    resolve_quote_evidence,
    resolve_token_evidence,
)


def rows():
    return [
        {
            "text": "Costs fell but outcomes remain uncertain.",
            "start_seconds": 1,
            "source_index": "c00t00s000",
        },
        {
            "text": "The next pilot will test the demand.",
            "start_seconds": 3,
            "source_index": "c00t00s001",
        },
    ]


def test_quote_preserves_punctuation_and_cross_segment_provenance():
    evidence = rows()
    assert match_quote("Costs fell but outcomes remain uncertain.", evidence) == evidence[:1]
    assert match_quote("remain uncertain. The next pilot will test", evidence) == evidence
    with pytest.raises(ValueError, match="absent"):
        match_quote("Costs fell and outcomes remain uncertain.", evidence)


def test_short_unknown_and_repeated_quotes_are_rejected():
    with pytest.raises(ValueError, match="12 to 800"):
        match_quote("Costs", rows())
    with pytest.raises(ValueError, match="ambiguous"):
        match_quote(rows()[0]["text"], rows() * 2)


def test_quote_cannot_borrow_from_another_topic_and_derived_times_are_exact():
    plan = {
        "outline": [
            {
                "topics": [
                    {"source_window": rows()[:1]},
                    {"source_window": rows()[1:]},
                ]
            }
        ]
    }
    output = {
        "mindmap": {
            "children": [
                {
                    "name": "Chapter",
                    "children": [
                        {
                            "name": "A",
                            "children": [{"name": "Fact A", "source_quote": rows()[0]["text"]}],
                        },
                        {
                            "name": "B",
                            "children": [{"name": "Fact B", "source_quote": rows()[1]["text"]}],
                        },
                    ],
                }
            ]
        },
        "highlights": [
            {"text": rows()[0]["text"], "source_quote": rows()[0]["text"], "start_seconds": 999}
        ],
        "qa": [],
        "keywords": [],
    }
    result = resolve_quote_evidence(output, plan)
    assert result["highlights"][0]["start_seconds"] == 1
    assert result["highlights"][0]["rewrite_kind"] == "exact"
    assert result["mindmap"]["children"][0]["children"][0]["children"][0]["source_indices"] == [
        "c00t00s000",
    ]
    assert output["highlights"][0]["start_seconds"] == 999
    output["mindmap"]["children"][0]["children"][0]["children"][0]["source_quote"] = rows()[1][
        "text"
    ]
    with pytest.raises(ValueError, match="absent"):
        resolve_quote_evidence(output, plan)
    payload = quote_expansion_payload(plan)
    assert "source_index" not in payload["outline"][0]["topics"][0]["source_window"][0]
    assert "source_index" in plan["outline"][0]["topics"][0]["source_window"][0]


def test_token_evidence_resolves_local_and_global_fields_server_side():
    plan = {
        "outline": [
            {
                "topics": [
                    {"source_window": rows()[:1]},
                    {"source_window": rows()[1:]},
                ]
            }
        ]
    }
    output = {
        "mindmap": {
            "children": [
                {
                    "name": "Chapter",
                    "children": [
                        {
                            "name": "A",
                            "children": [
                                {
                                    "name": "Fact A",
                                    "source_indices": ["c00t00s000"],
                                }
                            ],
                        },
                        {
                            "name": "B",
                            "children": [
                                {
                                    "name": "Fact B",
                                    "source_indices": ["c00t00s001"],
                                }
                            ],
                        },
                    ],
                }
            ]
        },
        "keywords": [
            {
                "keyword": "outcomes",
                "explanation": "A key term.",
                "source_indices": ["c00t00s001"],
                "start_seconds": 999,
            }
        ],
        "qa": [
            {
                "question": "What is tested?",
                "answer": "Demand is tested.",
                "source_indices": ["c00t00s001"],
                "start_seconds": 999,
            }
        ],
        "highlights": [
            {
                "text": "Costs fell but outcomes remain uncertain.",
                "reason": "It captures the tension.",
                "source_indices": ["c00t00s000"],
                "start_seconds": 999,
            }
        ],
    }

    result = resolve_token_evidence(output, plan)
    fact = result["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_quote"] == rows()[0]["text"]
    assert result["keywords"][0]["source_quote"] == rows()[1]["text"]
    assert result["keywords"][0]["start_seconds"] == rows()[1]["start_seconds"]
    assert "source_indices" not in result["keywords"][0]
    assert result["highlights"][0]["rewrite_kind"] == "exact"
    assert output["keywords"][0]["start_seconds"] == 999

    payload = quote_expansion_payload(plan, include_source_tokens=True)
    assert payload["outline"][0]["topics"][0]["source_window"][0]["source_index"] == (
        "c00t00s000"
    )
    assert payload["global_evidence_window"][0]["source_index"] == "c00t00s000"


def test_token_evidence_rejects_cross_topic_fact_tokens():
    plan = {
        "outline": [
            {
                "topics": [
                    {"source_window": rows()[:1]},
                    {"source_window": rows()[1:]},
                ]
            }
        ]
    }
    output = {
        "mindmap": {
            "children": [
                {
                    "name": "Chapter",
                    "children": [
                        {
                            "name": "A",
                            "children": [
                                {
                                    "name": "Fact A",
                                    "source_indices": ["c00t00s001"],
                                }
                            ],
                        },
                        {
                            "name": "B",
                            "children": [
                                {
                                    "name": "Fact B",
                                    "source_indices": ["c00t00s001"],
                                }
                            ],
                        },
                    ],
                }
            ]
        },
        "keywords": [],
        "qa": [],
        "highlights": [],
    }
    with pytest.raises(ValueError, match="outside its permitted token window"):
        resolve_token_evidence(output, plan)


def test_token_evidence_can_bound_only_global_derived_fields():
    plan = {
        "outline": [
            {"topics": [{"source_window": rows()}]}
        ]
    }
    output = {
        "mindmap": {
            "children": [
                {
                    "name": "Chapter",
                    "children": [
                        {
                            "name": "Topic",
                            "children": [{"name": "Fact", "source_indices": ["c00t00s000"]}],
                        }
                    ],
                }
            ]
        },
        "keywords": [
            {
                "keyword": "term",
                "explanation": "definition",
                "source_indices": ["c00t00s000", "c00t00s001"],
            }
        ],
        "qa": [],
        "highlights": [],
    }
    with pytest.raises(ValueError, match="1-1"):
        resolve_token_evidence(output, plan, global_max_tokens=1)
    result = resolve_token_evidence(output, plan, global_max_tokens=2)
    assert result["keywords"][0]["source_quote"].startswith("Costs fell")
