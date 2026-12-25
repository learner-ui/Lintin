import copy
import json

import pytest

from experiments.knowledge_reference_lab.evaluate_spine_semantics import (
    OUTPUT_CATEGORIES,
    neutral_items,
    validate_review,
)
from experiments.knowledge_reference_lab.summarize_coverage_audits import summarize


def test_review_compares_visible_keyword_explanation_not_source_quote():
    output = {category: [] for category in OUTPUT_CATEGORIES}
    output["mindmap"] = {"children": []}
    output["keywords"] = [
        {"term": "术语", "description": "真正的解释", "source_quote": "不应混入可见解释的原始来源"}
    ]
    assert neutral_items(output)["keywords"] == [{"text": "术语 真正的解释"}]
    output["keywords"] = [{"keyword": "术语", "explanation": "生产解释", "source_quote": "来源"}]
    assert neutral_items(output)["keywords"] == [{"text": "术语 生产解释"}]


def test_review_requires_every_item_and_rejects_invented_matches():
    packet = {
        side: {category: [{"id": f"{side}.{category}.0"}] for category in OUTPUT_CATEGORIES}
        for side in ("A", "B")
    }
    output = {
        "categories": [
            {
                "category": category,
                "alignments": [{"a_ids": [f"A.{category}.0"], "b_ids": [f"B.{category}.0"]}],
                "coverage_audit": [
                    {
                        "item_id": f"{side}.{category}.0",
                        "matching_ids": [f"{other}.{category}.0"],
                        "status": "direct",
                        "evidence": "Both entries express the same fact.",
                    }
                    for side, other in (("A", "B"), ("B", "A"))
                ],
            }
            for category in OUTPUT_CATEGORIES
        ]
    }
    assert validate_review(output, packet) == output
    invalid = copy.deepcopy(output)
    invalid["categories"][0]["alignments"][0]["b_ids"] = []
    with pytest.raises(ValueError, match="incomplete"):
        validate_review(invalid, packet)
    invalid["categories"][0]["alignments"][0]["b_ids"] = ["B.summary.0", "invented"]
    with pytest.raises(ValueError, match="invented"):
        validate_review(invalid, packet)


@pytest.mark.parametrize("source_side", ["A", "B"])
def test_bidirectional_coverage_cannot_omit_either_side(source_side):
    packet = {side: {category: [] for category in OUTPUT_CATEGORIES} for side in ("A", "B")}
    packet[source_side]["qa"] = [{"id": f"{source_side}.qa.0"}]
    output = {
        "categories": [
            {
                "category": category,
                "alignments": [
                    {
                        "a_ids": [x["id"] for x in packet["A"][category]],
                        "b_ids": [x["id"] for x in packet["B"][category]],
                    }
                ],
                "coverage_audit": [],
            }
            for category in OUTPUT_CATEGORIES
        ]
    }
    with pytest.raises(ValueError, match="incomplete coverage"):
        validate_review(output, packet)
    qa = next(row for row in output["categories"] if row["category"] == "qa")
    qa["coverage_audit"] = [
        {
            "item_id": f"{source_side}.qa.0",
            "matching_ids": [],
            "status": "missing",
            "evidence": "The other side has no QA.",
        }
    ]
    assert validate_review(output, packet) == output
    qa["coverage_audit"][0]["status"] = "direct"
    with pytest.raises(ValueError, match="contradicts"):
        validate_review(output, packet)
    qa["coverage_audit"][0]["matching_ids"] = [f"{source_side}.qa.0"]
    with pytest.raises(ValueError, match="same-side"):
        validate_review(output, packet)


def test_outline_timestamps_survive_neutral_projection():
    output = {category: [] for category in OUTPUT_CATEGORIES}
    output["mindmap"] = {"children": []}
    output["outline"] = [{"title": "Chapter", "preview": "Content", "start_seconds": 13.75}]
    assert neutral_items(output)["outline"][0]["start_seconds"] == 13.75


@pytest.mark.parametrize("candidate_side", ["A", "B"])
def test_summary_decodes_reference_side_after_symmetric_review(tmp_path, candidate_side):
    directory = tmp_path / "experiment/semantic"
    directory.mkdir(parents=True)
    packet = {"A": {"qa": [{"id": "A.qa.0"}]}, "B": {"qa": [{"id": "B.qa.0"}, {"id": "B.qa.1"}]}}
    audit = [
        {"item_id": "A.qa.0", "status": "direct"},
        {"item_id": "B.qa.0", "status": "direct"},
        {"item_id": "B.qa.1", "status": "missing"},
    ]
    (directory / "1-r1-v3.json").write_text(
        json.dumps(
            [
                {
                    "status": "SUCCEEDED",
                    "output": {
                        "categories": [{"category": "qa", "coverage_audit": audit, "issues": []}]
                    },
                }
            ]
        )
    )
    (directory / "packet-1-r1-v3.json").write_text(
        json.dumps(
            {
                "candidate_side": candidate_side,
                "coverage_schema": "bidirectional-items-v1",
                "user": json.dumps(packet),
            }
        )
    )
    row = summarize(tmp_path)["rows"][0]
    assert row["reference_coverage_usable"] is True
    assert row["reference_items"] == (2 if candidate_side == "A" else 1)
    assert row["missing"] == (1 if candidate_side == "A" else 0)


def test_summary_does_not_call_reverse_legacy_audit_reference_coverage(tmp_path):
    directory = tmp_path / "experiment/semantic"
    directory.mkdir(parents=True)
    packet = {"A": {"qa": [{"id": "A.qa.0"}]}, "B": {"qa": [{"id": "B.qa.0"}]}}
    (directory / "1-r1-v9.json").write_text(
        json.dumps(
            [
                {
                    "status": "SUCCEEDED",
                    "output": {
                        "categories": [
                            {
                                "category": "qa",
                                "coverage_audit": [{"reference_id": "B.qa.0", "status": "missing"}],
                                "issues": [],
                            }
                        ]
                    },
                }
            ]
        )
    )
    (directory / "packet-1-r1-v9.json").write_text(
        json.dumps({"candidate_side": "B", "user": json.dumps(packet)})
    )
    row = summarize(tmp_path)["rows"][0]
    assert row["reference_coverage_usable"] is False
    assert row["coverage_direction"] == "legacy_candidate_to_reference"
    assert row["reference_items"] == 1
    assert row["missing"] is None
