import pytest

from experiments.knowledge_reference_lab.summary_semantic_review import (
    decode_summary_review,
    split_summary_sentences,
    validate_summary_review,
)


def _review():
    return {
        "claim_audits": [
            {
                "claim_id": "T1",
                "A": {"status": "direct", "evidence": "A 保留了中心判断和限定。"},
                "B": {"status": "partial", "evidence": "B 只保留了中心判断。"},
            },
            {
                "claim_id": "T2",
                "A": {"status": "merged", "evidence": "A 将两条信息合并。"},
                "B": {"status": "direct", "evidence": "B 完整表达。"},
            },
        ],
        "side_assessments": [
            {
                "side": "A",
                "central_focus": "中心明确",
                "ordering": "coherent",
                "compression": "close",
                "issues": [],
            },
            {
                "side": "B",
                "central_focus": "中心明确",
                "ordering": "mixed",
                "compression": "overlong",
                "issues": [
                    {"severity": "minor", "dimension": "篇幅", "evidence": "略长。"}
                ],
            },
        ],
        "remaining_uncertainties": [],
    }


def test_split_summary_sentences_handles_chinese_without_spaces():
    assert split_summary_sentences("甲。乙！丙？", "zh") == ["甲。", "乙！", "丙？"]


def test_validate_and_decode_review_respects_candidate_side():
    review = _review()
    assert validate_summary_review(review, ["T1", "T2"]) == review
    decoded = decode_summary_review(review, candidate_side="B", claim_ids=["T1", "T2"])
    assert decoded["reference_side"] == "A"
    assert decoded["candidate_claim_status_counts"]["direct"] == 1
    assert decoded["candidate_claim_status_counts"]["partial"] == 1
    assert decoded["target_90_proven"] is False


@pytest.mark.parametrize(
    "mutate",
    [
        lambda value: value["claim_audits"].pop(),
        lambda value: value["claim_audits"][0]["A"].update(status="unknown"),
        lambda value: value["side_assessments"].pop(),
    ],
)
def test_validate_review_rejects_incomplete_or_invalid_output(mutate):
    review = _review()
    mutate(review)
    with pytest.raises(ValueError):
        validate_summary_review(review, ["T1", "T2"])
