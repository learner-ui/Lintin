import pytest

from experiments.knowledge_reference_lab.build_structure_fixture import build_case_fixture
from experiments.knowledge_reference_lab.structure_metrics import (
    chapter_boundary_metrics,
    chapter_records,
    compare_structure,
)


def _chapters(*rows):
    return [
        {
            "title": title,
            "start_seconds": start,
            "topics": [
                {"title": topic, "fact_count": facts}
                for topic, facts in topics
            ],
        }
        for title, start, topics in rows
    ]


def test_boundary_metrics_reports_extra_boundary_and_keeps_later_match() -> None:
    result = chapter_boundary_metrics([0, 100, 200], [0, 100, 150, 200], tolerance_seconds=2)

    assert result["status"] == "boundary_count_or_position_mismatch"
    assert result["matched_count"] == 3
    assert result["reference_recall"] == 1.0
    assert result["local_precision"] == 0.75
    assert result["unmatched_local_indices"] == [2]
    assert [(pair["reference_index"], pair["local_index"]) for pair in result["pairs"]] == [
        (0, 0),
        (1, 1),
        (2, 3),
    ]


def test_boundary_metrics_does_not_claim_missing_time_is_aligned() -> None:
    result = chapter_boundary_metrics([0, None], [0, 10])

    assert result["status"] == "unavailable"
    assert result["missing_reference_indices"] == [1]
    assert result["matched_count"] == 0


def test_chapter_records_counts_terminal_facts_by_topic() -> None:
    items = [
        {"depth": 1, "text": "Chapter"},
        {"depth": 2, "text": "Topic A"},
        {"depth": 3, "text": "Fact A1"},
        {"depth": 3, "text": "Fact A2"},
        {"depth": 2, "text": "Topic B"},
        {"depth": 3, "text": "Fact B1"},
    ]

    assert chapter_records(items, [42])[0] == {
        "title": "Chapter",
        "start_seconds": 42,
        "topics": [
            {"title": "Topic A", "fact_count": 2},
            {"title": "Topic B", "fact_count": 1},
        ],
    }


def test_case_fixture_keeps_only_observable_structure() -> None:
    fixture = build_case_fixture(
        {
            "id": "ref-1",
            "type": "short_news",
            "role": "short",
            "center_question": "What changed?",
            "boundary_rule": "Keep the two independent sections.",
        },
        {"id": "podwise-1", "title": "Example"},
        {
            "outline": [
                {"title": "Chapter", "start_locate": 0},
            ],
        },
        [
            {"depth": 1, "text": "Chapter"},
            {"depth": 2, "text": "Topic"},
            {"depth": 3, "text": "Fact"},
        ],
    )

    assert fixture["chapters"][0]["topics"] == [{"title": "Topic", "fact_count": 1}]
    assert "transcript" not in fixture


def test_compare_structure_keeps_boundary_topic_and_fact_failures_separate() -> None:
    reference = _chapters(
        ("One", 0, [("Alpha", 2), ("Beta", 1)]),
        ("Two", 100, [("Gamma", 1)]),
    )
    local = _chapters(
        ("One", 0, [("Alpha", 1), ("Beta", 1)]),
        ("Inserted", 50, [("Noise", 1)]),
        ("Two", 100, [("Gamma", 2)]),
    )

    result = compare_structure(reference, local, boundary_tolerance_seconds=1)

    assert result["chapter_boundaries"]["status"] == "boundary_count_or_position_mismatch"
    assert result["chapter_boundaries"]["unmatched_local_indices"] == [1]
    assert result["topic_coverage"]["status"] == "mismatch"
    assert result["topic_coverage"]["unmatched_local_topics"] == [
        {"chapter_index": 1, "topic_index": 0}
    ]
    assert result["fact_density"]["status"] == "mismatch"
    assert result["fact_density"]["fact_count_delta"] == 1
    assert result["fact_density"]["topics_with_exact_fact_count"] == 1
    assert result["target_95_proven"] is False


def test_compare_structure_does_not_match_topics_across_unmatched_chapters() -> None:
    reference = _chapters(("One", 0, [("Alpha", 1)]), ("Two", 100, [("Beta", 1)]))
    local = _chapters(("One", 0, [("Alpha", 1)]), ("Wrong", 40, [("Beta", 1)]))

    result = compare_structure(reference, local, boundary_tolerance_seconds=1)

    assert result["chapter_boundaries"]["unmatched_reference_indices"] == [1]
    assert result["chapter_boundaries"]["unmatched_local_indices"] == [1]
    assert result["topic_coverage"]["matched_topic_count"] == 1
    assert result["topic_coverage"]["unmatched_reference_topics"] == [
        {"chapter_index": 1, "topic_index": 0}
    ]
    assert result["topic_coverage"]["unmatched_local_topics"] == [
        {"chapter_index": 1, "topic_index": 0}
    ]


@pytest.mark.parametrize("tolerance", [-1, float("inf")])
def test_boundary_metrics_rejects_invalid_tolerance(tolerance: float) -> None:
    with pytest.raises(ValueError, match="tolerance_seconds"):
        chapter_boundary_metrics([0], [0], tolerance_seconds=tolerance)
