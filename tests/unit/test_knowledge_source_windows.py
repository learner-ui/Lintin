from copy import deepcopy

import pytest

from podcast_news_lab.episodes.knowledge_planning import (
    PlannedKnowledgeGeneration,
    validate_indexed_source_content_outline,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _indexed_expansion_plan,
    bounded_prompt_source_text,
    check_expansion_prompt_size,
    complete_source_text,
)
from podcast_news_lab.prompt_registry import get_prompt


def source_fixture():
    text = "A complete English sentence with spaces. " * 8 + "Important final qualification."
    segments = [{"id": "raw1", "start_seconds": 2.0, "text": text}]
    anchors = [
        {"segment_id": "raw1", "start_seconds": 2.0, "text": text[:32], "source_text": text[:64]}
    ]
    plan = validate_indexed_source_content_outline(
        {
            "outline": [
                {
                    "title": "Chapter",
                    "source_index": 0,
                    "preview": "Preview.",
                    "topics": [{"title": "Topic", "focus": "Focus.", "source_index": 0}],
                }
            ]
        },
        anchors,
    )
    return anchors, segments, plan


def test_complete_window_preserves_exact_tail_spaces_and_existing_identity():
    anchors, segments, plan = source_fixture()
    before = deepcopy((anchors, segments, plan))
    legacy = _indexed_expansion_plan(plan, anchors, namespaced_source_tokens=True)
    result = _indexed_expansion_plan(
        plan,
        anchors,
        namespaced_source_tokens=True,
        complete_segments=segments,
    )
    window = result["outline"][0]["topics"][0]["source_window"]
    assert window[0]["text"] == segments[0]["text"]
    assert window[0]["text"].endswith("Important final qualification.")
    window[0]["text"] = legacy["outline"][0]["topics"][0]["source_window"][0]["text"]
    assert result == legacy
    assert (anchors, segments, plan) == before


@pytest.mark.parametrize("mutation", ["missing", "duplicate", "time", "text", "empty"])
def test_complete_text_rejects_missing_mismatched_or_ambiguous_sources(mutation):
    anchors, segments, _ = source_fixture()
    if mutation == "missing":
        segments = []
    elif mutation == "duplicate":
        segments *= 2
    elif mutation == "time":
        segments[0]["start_seconds"] = 99
    elif mutation == "text":
        segments[0]["text"] = "An unrelated source with the same ID."
    else:
        segments[0]["text"] = " "
    with pytest.raises(ValueError):
        complete_source_text(anchors, segments)


def test_complete_candidate_keeps_instructions_identical_for_input_ablation():
    old = get_prompt("episode.knowledge", "episode-knowledge-v38-namespaced-topic-source-tokens")
    new = get_prompt("episode.knowledge", "episode-knowledge-v39-complete-source-text")
    assert new.system_template == old.system_template
    assert new.user_template == old.user_template
    assert new.version != old.version
    assert get_prompt("episode.knowledge").version == (
        "episode-knowledge-v43-editorial-summary-compression"
    )


def test_bounded_prompt_preview_preserves_whitespace_and_exact_prefix():
    value = "First word, second word. " + "tail " * 100
    preview = bounded_prompt_source_text(value, maximum=21)
    assert preview == "First word, second word."
    assert "First word" in preview
    assert "  " not in preview
    with pytest.raises(ValueError, match="positive integer"):
        bounded_prompt_source_text(value, maximum=0)


def test_v42_payload_bounds_model_text_but_keeps_complete_server_plan():
    anchors = [
        {
            "segment_id": "s1",
            "start_seconds": 1,
            "text": "Boundary source content.",
            "source_text": "Boundary source content.",
        },
        {
            "segment_id": "s2",
            "start_seconds": 2,
            "text": "Second topic source content.",
            "source_text": "Second topic source content.",
        },
    ]
    plan = validate_indexed_source_content_outline(
        {
            "outline": [
                {
                    "title": "Chapter",
                    "source_index": 0,
                    "preview": "Preview.",
                    "topics": [
                        {"title": "Topic", "focus": "Focus.", "source_index": 0},
                        {"title": "Second", "focus": "Focus.", "source_index": 1},
                    ],
                }
            ]
        },
        anchors,
    )
    complete = [
        {
            "id": "s1",
            "start_seconds": 1,
            "text": "Boundary source content. " + "full detail " * 200,
        },
        {
            "id": "s2",
            "start_seconds": 2,
            "text": "Second topic source content. " + "other detail " * 200,
        },
    ]
    server_plan = _indexed_expansion_plan(
        plan,
        anchors,
        global_window_indices=True,
        namespaced_source_tokens=True,
        complete_segments=complete,
        grouped_source_tokens=True,
    )
    from podcast_news_lab.episodes.knowledge_quote_evidence import quote_expansion_payload

    payload = quote_expansion_payload(
        server_plan,
        include_source_tokens=True,
        include_allowed_source_indices=True,
        bounded_source_text=True,
    )
    server_text = server_plan["outline"][0]["topics"][0]["source_window"][0]["text"]
    model_text = payload["outline"][0]["topics"][0]["source_window"][0]["text"]
    assert len(model_text) < len(server_text)
    assert model_text.startswith("Boundary source content.")
    assert server_plan["outline"][0]["topics"][0]["allowed_source_indices"] == ["c00t00s000"]
    assert payload["outline"][0]["topics"][0]["allowed_source_indices"] == ["c00t00s000"]
    assert server_plan["outline"][0]["topics"][0]["source_window"][0][
        "_source_segment_ids"
    ] == ["s1"]
    assert "_source_segment_ids" not in payload["outline"][0]["topics"][0]["source_window"][0]
    assert len(payload["global_evidence_window"][0]["text"]) <= len(model_text)


def test_complete_source_option_cannot_silently_change_legacy_protocol():
    with pytest.raises(ValueError, match="namespaced"):
        PlannedKnowledgeGeneration(lambda **_: {}, "text", complete_source_segments=[])


def test_prompt_budget_counts_both_messages_and_never_truncates():
    check_expansion_prompt_size("abc", "de", maximum=5)
    with pytest.raises(ValueError, match="no request sent"):
        check_expansion_prompt_size("abc", "def", maximum=5)
    with pytest.raises(ValueError, match="positive integer"):
        check_expansion_prompt_size("", "", maximum=True)
