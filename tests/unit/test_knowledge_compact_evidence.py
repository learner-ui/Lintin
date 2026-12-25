import re

import pytest

from podcast_news_lab.episodes.knowledge_planning import validate_indexed_source_content_outline
from podcast_news_lab.episodes.knowledge_quote_evidence import (
    compact_token_evidence_payload,
    resolve_compact_token_evidence,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _compact_evidence_expansion_plan,
)

TOKEN = re.compile(r"^[tg]_[a-z2-7]{10}$")


def _compact_fixture(*, unit_limit: int = 20):
    texts = [
        "First topic opening. ",
        "First topic mechanism. ",
        "First topic consequence. ",
        "Second topic opening. ",
        "Second topic conclusion. ",
    ]
    anchors = [
        {
            "segment_id": f"s{index + 1}",
            "start_seconds": float(index + 1),
            "text": text,
            "source_text": text,
        }
        for index, text in enumerate(texts)
    ]
    plan = validate_indexed_source_content_outline(
        {
            "outline": [
                {
                    "title": "Chapter",
                    "source_index": 0,
                    "preview": "Preview.",
                    "topics": [
                        {"title": "First", "focus": "First scope.", "source_index": 0},
                        {"title": "Second", "focus": "Second scope.", "source_index": 3},
                    ],
                }
            ]
        },
        anchors,
    )
    complete = [
        {
            "id": anchor["segment_id"],
            "start_seconds": anchor["start_seconds"],
            "text": text,
        }
        for anchor, text in zip(anchors, texts, strict=True)
    ]
    return (
        anchors,
        complete,
        _compact_evidence_expansion_plan(
            plan,
            anchors,
            complete_segments=complete,
            topic_max_nonspace_chars=unit_limit,
        ),
    )


def _all_rows(plan):
    return [
        row
        for chapter in plan["outline"]
        for topic in chapter["topics"]
        for row in topic["source_window"]
    ]


def _output(plan, *, fact_tokens, global_tokens=()):
    topics = plan["outline"][0]["topics"]
    return {
        "summary": "Summary",
        "takeaways": [],
        "outline": [],
        "mindmap": {
            "name": "Root",
            "children": [
                {
                    "name": "Chapter",
                    "children": [
                        {
                            "name": topics[0]["title"],
                            "children": [{"name": "Fact", "source_indices": list(fact_tokens)}],
                        },
                        {
                            "name": topics[1]["title"],
                            "children": [{"name": "Other", "source_indices": [
                                topics[1]["source_window"][0]["source_index"]
                            ]}],
                        },
                    ],
                }
            ],
        },
        "keywords": (
            [{
                "keyword": "term",
                "explanation": "Definition.",
                "source_indices": list(global_tokens),
            }]
            if global_tokens
            else []
        ),
        "highlights": [],
        "qa": [],
        "coverage": [],
    }


def test_v43_units_preserve_complete_text_and_bound_each_unit():
    anchors, _complete, plan = _compact_fixture(unit_limit=20)
    topic_rows = _all_rows(plan)
    assert topic_rows
    assert all(TOKEN.fullmatch(row["source_index"]) for row in topic_rows)
    assert all(
        len("".join(row["text"].split())) <= 20
        for row in topic_rows
    )
    source_text = "".join(anchor["source_text"] for anchor in anchors)
    rendered_text = "".join(row["text"] for row in topic_rows)
    assert "".join(rendered_text.split()) in "".join(source_text.split())
    assert "First topic consequence." in rendered_text
    assert "Second topic conclusion." in rendered_text
    assert all(row["_source_segment_ids"] for row in topic_rows)


def test_v43_uses_independent_global_namespace_and_hides_persistent_ids():
    _anchors, complete, plan = _compact_fixture(unit_limit=20)
    topic_tokens = {
        row["source_index"]
        for row in _all_rows(plan)
    }
    global_rows = plan["global_evidence_window"]
    global_tokens = {row["source_index"] for row in global_rows}
    assert topic_tokens.isdisjoint(global_tokens)
    assert all(token.startswith("t_") for token in topic_tokens)
    assert all(token.startswith("g_") for token in global_tokens)
    assert all(row["_owner_topic"] == [0, 0] or row["_owner_topic"] == [0, 1]
               for row in global_rows)

    payload = compact_token_evidence_payload(plan)
    assert all(
        "_source_segment_ids" not in row
        for row in payload["global_evidence_window"]
    )
    assert all(
        "_source_segment_ids" not in row
        for row in payload["outline"][0]["topics"][0]["source_window"]
    )
    assert payload["global_evidence_window"][0]["owner_topic"] == {
        "chapter_index": 0,
        "topic_index": 0,
    }
    assert payload["outline"][0]["topics"][0]["source_window"][0]["text"]
    assert complete[-1]["text"] in " ".join(
        row["text"] for row in plan["global_evidence_window"]
    )


def test_v43_global_budget_samples_but_retains_each_owner_topic():
    _anchors, _complete, plan = _compact_fixture(unit_limit=20)
    sampled = _compact_evidence_expansion_plan(
        {
            "outline": [
                {
                    "title": "Chapter",
                    "source_segment_id": "s1",
                    "boundary_evidence": "First topic opening.",
                    "preview": "Preview.",
                    "topics": [
                        {
                            "title": "First",
                            "focus": "First scope.",
                            "source_segment_id": "s1",
                            "source_segment_range": {
                                "start_segment_id": "s1",
                                "end_segment_id": "s3",
                            },
                        },
                        {
                            "title": "Second",
                            "focus": "Second scope.",
                            "source_segment_id": "s4",
                            "source_segment_range": {
                                "start_segment_id": "s4",
                                "end_segment_id": "s5",
                            },
                        },
                    ],
                }
            ]
        },
        _anchors,
        complete_segments=_complete,
        topic_max_nonspace_chars=20,
        global_max_nonspace_chars=45,
    )
    assert sampled["global_evidence_window_meta"]["sampled"] is True
    owners = {tuple(row["_owner_topic"]) for row in sampled["global_evidence_window"]}
    assert owners == {(0, 0), (0, 1)}


def test_v43_resolves_adjacent_units_to_one_compact_range():
    _anchors, _complete, plan = _compact_fixture(unit_limit=20)
    rows = plan["outline"][0]["topics"][0]["source_window"]
    result = resolve_compact_token_evidence(
        _output(plan, fact_tokens=[rows[0]["source_index"], rows[1]["source_index"]]),
        plan,
    )
    fact = result["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_segment_ids"] == ["s1"]
    assert fact["source_segment_range"] == {
        "start_segment_id": "s1",
        "end_segment_id": "s2",
    }
    assert "source_indices" not in fact
    assert fact["source_quote"].startswith("First topic opening.")


def test_v43_does_not_fabricate_a_range_for_noncontiguous_units():
    _anchors, _complete, plan = _compact_fixture(unit_limit=20)
    rows = plan["outline"][0]["topics"][0]["source_window"]
    result = resolve_compact_token_evidence(
        _output(plan, fact_tokens=[rows[0]["source_index"], rows[2]["source_index"]]),
        plan,
    )
    fact = result["mindmap"]["children"][0]["children"][0]["children"][0]
    assert fact["source_segment_ids"] == ["s1", "s3"]
    assert "source_segment_range" not in fact


def test_v43_global_fields_require_global_tokens_and_qa_one_owner_topic():
    _anchors, _complete, plan = _compact_fixture(unit_limit=20)
    topic_rows = plan["outline"][0]["topics"]
    global_rows = plan["global_evidence_window"]
    with pytest.raises(ValueError, match="wrong.*namespace"):
        resolve_compact_token_evidence(
            _output(plan, fact_tokens=[topic_rows[0]["source_window"][0]["source_index"]],
                    global_tokens=[topic_rows[0]["source_window"][0]["source_index"]]),
            plan,
        )

    output = _output(
        plan,
        fact_tokens=[topic_rows[0]["source_window"][0]["source_index"]],
        global_tokens=[global_rows[0]["source_index"]],
    )
    output["qa"] = [{
        "question": "Question",
        "answer": "Answer",
        "source_indices": [
            global_rows[0]["source_index"],
            next(row["source_index"] for row in global_rows if row["_owner_topic"] == [0, 1]),
        ],
    }]
    with pytest.raises(ValueError, match="one owner topic"):
        resolve_compact_token_evidence(output, plan)


@pytest.mark.parametrize(
    "values,pattern",
    [
        (["g_not_a_topic_token"], "unknown|out-of-scope|wrong"),
        (["t_aaaaaaaaaa", "t_aaaaaaaaaa"], "unique"),
    ],
)
def test_v43_rejects_unknown_or_duplicate_tokens(values, pattern):
    _anchors, _complete, plan = _compact_fixture(unit_limit=20)
    with pytest.raises(ValueError, match=pattern):
        resolve_compact_token_evidence(_output(plan, fact_tokens=values), plan)
