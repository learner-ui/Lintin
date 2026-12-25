import json
from copy import deepcopy

import pytest

from podcast_news_lab.episodes.knowledge_planning import (
    PlannedKnowledgeGeneration,
    validate_indexed_source_content_outline,
)
from podcast_news_lab.episodes.knowledge_quote_evidence import (
    deterministic_token_evidence_payload,
    resolve_deterministic_token_evidence,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _deterministic_evidence_expansion_plan,
)


def _fixture():
    anchors = [
        {
            "segment_id": f"s{index}",
            "start_seconds": float(index),
            "text": text,
            "source_text": text,
        }
        for index, text in enumerate(
            (
                "First topic establishes the mechanism.",
                "First topic produces a measurable consequence.",
                "Second topic introduces a separate constraint.",
                "Second topic changes the practical outcome.",
            ),
            start=1,
        )
    ]
    plan = validate_indexed_source_content_outline(
        {
            "outline": [
                {
                    "title": "Locked chapter",
                    "source_index": 0,
                    "preview": "A complete chapter preview.",
                    "topics": [
                        {"title": "First topic", "focus": "First scope.", "source_index": 0},
                        {"title": "Second topic", "focus": "Second scope.", "source_index": 2},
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
            "text": anchor["text"],
        }
        for anchor in anchors
    ]
    return anchors, complete, _deterministic_evidence_expansion_plan(
        plan,
        anchors,
        complete_segments=complete,
    )


def _output(plan, *, fact_tokens=None, qa_tokens=None):
    topics = plan["outline"][0]["topics"]
    first_token = topics[0]["source_window"][0]["source_index"]
    second_token = topics[1]["source_window"][0]["source_index"]
    return {
        "summary": "Summary",
        "takeaways": [],
        "outline": [],
        "mindmap": {
            "name": "Root",
            "children": [
                {
                    "name": "Chapter",
                    "chapter_index": 0,
                    "children": [
                        {
                            "name": "First topic",
                            "topic_index": 0,
                            "children": [
                                {
                                    "name": "First fact",
                                    "source_indices": fact_tokens or [first_token],
                                }
                            ],
                        },
                        {
                            "name": "Second topic",
                            "topic_index": 1,
                            "children": [
                                {"name": "Second fact", "source_indices": [second_token]}
                            ],
                        },
                    ],
                }
            ],
        },
        "keywords": [],
        "highlights": [],
        "qa": (
            [
                {
                    "question": "How do the two topics interact?",
                    "answer": "The answer compares both supplied mechanisms.",
                    "source_indices": list(qa_tokens),
                }
            ]
            if qa_tokens
            else []
        ),
        "coverage": [],
    }


def test_v44_uses_short_deterministic_catalog_ids_and_hides_internal_refs():
    _anchors, _complete, plan = _fixture()
    first_rows = plan["outline"][0]["topics"][0]["source_window"]
    second_rows = plan["outline"][0]["topics"][1]["source_window"]
    assert [row["source_index"] for row in first_rows] == ["t0_0_0"]
    assert [row["source_index"] for row in second_rows] == ["t0_1_0"]
    assert [row["source_index"] for row in plan["global_evidence_window"]] == ["g0", "g1"]

    payload = deterministic_token_evidence_payload(plan)
    assert all("_source_segment_ids" not in row for row in payload["global_evidence_window"])
    assert all("_owner_topic" not in row for row in payload["global_evidence_window"])
    assert payload["global_evidence_window"][0]["owner_topic"] == {
        "chapter_index": 0,
        "topic_index": 0,
    }


def test_v44_allows_cross_topic_qa_but_keeps_facts_topic_local():
    _anchors, _complete, plan = _fixture()
    output = _output(plan, qa_tokens=["g0", "g1"])
    result = resolve_deterministic_token_evidence(output, plan)
    assert result["qa"][0]["start_seconds"] == 1.0
    assert "First topic establishes" in result["qa"][0]["source_quote"]
    assert "Second topic introduces" in result["qa"][0]["source_quote"]
    assert result["mindmap"]["children"][0]["children"][0]["children"][0][
        "source_segment_ids"
    ] == ["s1"]

    first_token = plan["outline"][0]["topics"][0]["source_window"][0]["source_index"]
    with pytest.raises(ValueError, match="wrong.*namespace"):
        resolve_deterministic_token_evidence(
            _output(plan, fact_tokens=["g0"]),
            plan,
        )
    with pytest.raises(ValueError, match="unknown or out-of-scope"):
        resolve_deterministic_token_evidence(
            _output(plan, fact_tokens=["t9_9_9"]),
            plan,
        )
    assert first_token == "t0_0_0"


def test_v44_rejects_a_plan_with_noncanonical_local_ordinals():
    _anchors, _complete, plan = _fixture()
    plan["outline"][0]["topics"][0]["source_window"][0]["source_index"] = "t0_0_9"
    with pytest.raises(ValueError, match="expected local ordinal"):
        resolve_deterministic_token_evidence(_output(plan), plan)


def test_v45_allows_six_global_tokens_but_keeps_topic_facts_scoped():
    _anchors, _complete, plan = _fixture()
    for global_index in range(2, 6):
        row = deepcopy(plan["global_evidence_window"][-1])
        row["source_index"] = f"g{global_index}"
        row["text"] = f"Additional global evidence {global_index}."
        row["start_seconds"] = float(10 + global_index)
        row["_source_order"] = 10 + global_index
        row["_unit_order"] = 0
        plan["global_evidence_window"].append(row)

    output = _output(plan, qa_tokens=[f"g{index}" for index in range(6)])
    resolved = resolve_deterministic_token_evidence(
        output,
        plan,
        fact_max_units=4,
        global_max_units=6,
    )
    assert "Additional global evidence 5" in resolved["qa"][0]["source_quote"]

    too_many = _output(plan, qa_tokens=[f"g{index}" for index in range(7)])
    with pytest.raises(ValueError, match="1-6"):
        resolve_deterministic_token_evidence(
            too_many,
            plan,
            fact_max_units=4,
            global_max_units=6,
        )


@pytest.mark.parametrize("mode", [4, 7, 51, 52])
def test_planned_generation_selects_v44_before_legacy_index_resolution(mode):
    calls = []
    anchors, complete, plan = _fixture()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "A complete chapter preview.",
                        "topics": [
                            {"title": "First topic", "focus": "First scope.", "source_index": 0},
                            {"title": "Second topic", "focus": "Second scope.", "source_index": 2},
                        ],
                    }
                ]
            }
            if mode in (7, 51, 52):
                chapter = output["outline"][0]
                chapter.update(
                    chapter_role="core_question", boundary_basis="episode_start",
                    boundary_reason="The source develops one independent mechanism.",
                )
                for index, topic in enumerate(chapter["topics"]):
                    topic["support_source_range"] = {
                        "start_source_index": index * 2,
                        "end_source_index": index * 2 + 1,
                    }
        else:
            payload = json.loads(
                kwargs["user"].split("<locked_content_outline>\n")[1].split(
                    "\n</locked_content_outline>"
                )[0]
            )
            first = payload["outline"][0]["topics"][0]["source_window"][0]["source_index"]
            second = payload["outline"][0]["topics"][1]["source_window"][0]["source_index"]
            global_rows = payload["global_evidence_window"]
            output = _output(
                plan,
                fact_tokens=[first],
                qa_tokens=[global_rows[0]["source_index"], global_rows[1]["source_index"]],
            )
            output["mindmap"]["children"][0]["children"][0]["children"][0][
                "source_indices"
            ] = [first]
            output["mindmap"]["children"][0]["children"][1]["children"][0][
                "source_indices"
            ] = [second]
            if mode == 52:
                assert "quote_budget" not in payload
                assert payload["evidence_contract"]["complete_support_preserved"] is True
                for topic in output["mindmap"]["children"][0]["children"]:
                    for fact in topic["children"]:
                        fact["display_source_index"] = fact["source_indices"][0]
                output["qa"][0]["display_source_index"] = global_rows[0]["source_index"]
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "UNIQUE-FULL-TRANSCRIPT",
        source_evidence_v15=True,
        complete_source_segments=complete,
        **{f"output_token_evidence_v{min(mode, 7)}": True},
        source_bounded_evidence=mode in (51, 52),
        evidence_excerpts=mode == 52,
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
        "episode-chapter-outline-v13-editorial-coverage" if mode == 4
        else "episode-chapter-outline-v22-adaptive-density-audit"
        if mode == 52
        else "episode-chapter-outline-v17-editorial-support-ranges",
        "episode-knowledge-v44-deterministic-evidence" if mode == 4
        else "episode-knowledge-v50-preflight-evidence-budget" if mode == 7
        else "episode-knowledge-v51-source-bounded-evidence" if mode == 51
        else "episode-knowledge-v52-complete-support-excerpts",
    ]
    assert "UNIQUE-FULL-TRANSCRIPT" not in calls[1]["user"]
    assert result["output"]["qa"][0]["start_seconds"] == 1.0
    if mode == 52:
        assert len(result["output"]["qa"][0]["source_evidence"]["units"]) == 2


@pytest.mark.parametrize("visible_budget", [False, True])
def test_planned_generation_selects_v45_editorial_plan_and_density_candidate(visible_budget):
    calls = []
    anchors, complete, plan = _fixture()

    def run(**kwargs):
        calls.append(kwargs)
        if kwargs["task"] == "knowledge.plan":
            output = {
                "outline": [
                    {
                        "title": "Locked chapter",
                        "source_index": 0,
                        "preview": "A complete chapter preview.",
                        "topics": [
                            {"title": "First topic", "focus": "First scope.", "source_index": 0},
                            {"title": "Second topic", "focus": "Second scope.", "source_index": 2},
                        ],
                    }
                ]
            }
        else:
            payload = json.loads(
                kwargs["user"].split("<locked_content_outline>\n")[1].split(
                    "\n</locked_content_outline>"
                )[0]
            )
            first = payload["outline"][0]["topics"][0]["source_window"][0]["source_index"]
            second = payload["outline"][0]["topics"][1]["source_window"][0]["source_index"]
            global_rows = payload["global_evidence_window"]
            assert ("quote_budget" in payload) is visible_budget
            if visible_budget:
                assert all(
                    row["nonspace_characters"] == len("".join(row["text"].split()))
                    for row in global_rows
                )
            output = _output(
                plan,
                fact_tokens=[first],
                qa_tokens=[global_rows[0]["source_index"], global_rows[1]["source_index"]],
            )
            output["mindmap"]["children"][0]["children"][0]["children"][0][
                "source_indices"
            ] = [first]
            output["mindmap"]["children"][0]["children"][1]["children"][0][
                "source_indices"
            ] = [second]
        return {"run_id": "run", "output": kwargs["output_validator"](output)}

    result = PlannedKnowledgeGeneration(
        run,
        "UNIQUE-FULL-TRANSCRIPT",
        source_evidence_v15=True,
        complete_source_segments=complete,
        output_token_evidence_v5=True,
        evidence_budget_v1=visible_budget,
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
        "episode-chapter-outline-v14-editorial-boundaries",
        "episode-knowledge-v48-visible-evidence-budget"
        if visible_budget else "episode-knowledge-v45-editorial-density",
    ]
    assert result["output"]["qa"][0]["start_seconds"] == 1.0


def test_visible_budget_preserves_full_text_ids_and_legacy_payload():
    _anchors, _complete, plan = _fixture()
    original = deepcopy(plan)
    legacy = deterministic_token_evidence_payload(plan)
    visible = deterministic_token_evidence_payload(plan, include_quote_budget=True)
    assert plan == original
    budget = visible.pop("quote_budget")
    assert budget["min_nonspace_characters"] == 12
    assert budget["max_nonspace_characters"] == 800
    assert budget["fact_max_units"] == 4
    assert budget["derived_max_units"] == 6
    windows = [visible["global_evidence_window"]] + [
        topic["source_window"]
        for chapter in visible["outline"]
        for topic in chapter["topics"]
    ]
    for window in windows:
        for row in window:
            assert row.pop("nonspace_characters") == len("".join(row["text"].split()))
    assert visible == legacy


@pytest.mark.parametrize("characters,valid", [(11, False), (12, True), (800, True), (801, False)])
def test_visible_budget_agrees_with_strict_resolver_at_character_boundaries(characters, valid):
    _anchors, _complete, plan = _fixture()
    plan["global_evidence_window"][0]["text"] = "字 \t\n" * characters
    payload = deterministic_token_evidence_payload(plan, include_quote_budget=True)
    assert payload["global_evidence_window"][0]["nonspace_characters"] == characters
    output = _output(plan, qa_tokens=["g0"])
    if valid:
        resolved = resolve_deterministic_token_evidence(output, plan, global_max_units=6)
        assert len("".join(resolved["qa"][0]["source_quote"].split())) == characters
    else:
        with pytest.raises(ValueError, match="12 to 800"):
            resolve_deterministic_token_evidence(output, plan, global_max_units=6)


def test_two_individually_valid_units_can_exceed_quote_budget_without_being_truncated():
    _anchors, _complete, plan = _fixture()
    for row in plan["global_evidence_window"]:
        row["text"] = "Source evidence. " * 30
    payload = deterministic_token_evidence_payload(plan, include_quote_budget=True)
    lengths = [row["nonspace_characters"] for row in payload["global_evidence_window"]]
    assert all(12 <= length <= 800 for length in lengths)
    assert sum(lengths) > 800
    output = _output(plan, qa_tokens=["g0", "g1"])
    original = deepcopy(output)
    with pytest.raises(ValueError, match="12 to 800"):
        resolve_deterministic_token_evidence(output, plan, global_max_units=6)
    assert output == original


def test_source_bounded_evidence_accepts_more_than_twelve_units_without_truncation():
    _anchors, _complete, plan = _fixture()
    topic = plan["outline"][0]["topics"][0]
    for i in range(1, 13):
        row = deepcopy(topic["source_window"][0])
        row.update(source_index=f"t0_0_{i}", text=f"Additional supported detail {i}.")
        row["_unit_order"] = i
        topic["source_window"].append(row)
    topic["allowed_source_indices"] = [r["source_index"] for r in topic["source_window"]]
    for i in range(2, 13):
        row = deepcopy(plan["global_evidence_window"][-1])
        row.update(source_index=f"g{i}", text=f"Another supported conclusion {i}.")
        row["_unit_order"] = i
        plan["global_evidence_window"].append(row)
    output = _output(plan, fact_tokens=topic["allowed_source_indices"],
                     qa_tokens=[f"g{i}" for i in range(13)])
    before = deepcopy(output)
    with pytest.raises(ValueError, match="1-4"):
        resolve_deterministic_token_evidence(output, plan)
    resolved = resolve_deterministic_token_evidence(
        output, plan, fact_max_units=None, global_max_units=None,
    )
    assert output == before
    assert "detail 12" in resolved["mindmap"]["children"][0]["children"][0]["children"][0][
        "source_quote"
    ]
    assert "conclusion 12" in resolved["qa"][0]["source_quote"]
    for invalid in (["g0"], ["t9_9_9"], ["t0_0_0", "t0_0_0"], []):
        malformed = deepcopy(output)
        malformed["mindmap"]["children"][0]["children"][0]["children"][0][
            "source_indices"
        ] = invalid
        with pytest.raises(ValueError):
            resolve_deterministic_token_evidence(
                malformed, plan, fact_max_units=None, global_max_units=None,
            )
    payload = deterministic_token_evidence_payload(
        plan, include_quote_budget=True, source_bounded_evidence=True,
    )
    assert payload["quote_budget"]["fact_max_units"] is None
    assert payload["quote_budget"]["derived_max_units"] is None
    assert payload["quote_budget"]["max_nonspace_characters"] == 800
