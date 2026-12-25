import pytest

from podcast_news_lab.episodes.knowledge_boundary_planning import (
    validate_boundary_decision_plan,
)


def _anchors():
    return [
        {"segment_id": "s1", "start_seconds": 1.0, "text": "节目先提出第一个中心问题。"},
        {"segment_id": "s2", "start_seconds": 2.0, "text": "第一个问题继续展开并给出关键变化。"},
        {
            "segment_id": "s3", "start_seconds": 3.0,
            "text": "这里出现短暂转折但仍服务于第一个问题。",
        },
        {
            "segment_id": "s4", "start_seconds": 4.0,
            "text": "节目转向另一个独立问题并开始新的论证。",
        },
    ]


def _decision(source_index, *, decision="keep", title=None, role=None, basis=None, reason=""):
    return {
        "source_index": source_index,
        "decision": decision,
        "chapter_title": title,
        "chapter_role": role,
        "boundary_basis": basis,
        "boundary_reason": reason,
        "merge_into_source_index": None,
    }


def test_boundary_plan_resolves_source_evidence_and_keeps_merge_audit():
    output = {
        "boundary_decisions": [
            _decision(
                0,
                title="第一个中心问题及其关键变化",
                role="core_question",
                basis="episode_start",
                reason="节目从这里正式提出并持续回答第一个中心问题。",
            ),
            {
                **_decision(
                    2,
                    decision="merge",
                    reason="该转折只是前一问题的补充，没有形成新的阅读问题。",
                ),
                "merge_into_source_index": 0,
            },
            _decision(
                3,
                title="另一个独立问题与新的论证方向",
                role="core_question",
                basis="central_question_change",
                reason="主持人转向新的问题，后文围绕它展开完整论证。",
            ),
        ]
    }

    result = validate_boundary_decision_plan(output, _anchors())

    assert [item["source_segment_id"] for item in result["boundary_decisions"]] == [
        "s1",
        "s3",
        "s4",
    ]
    assert result["boundary_decisions"][0]["start_seconds"] == 1.0
    assert result["boundary_decisions"][0]["boundary_evidence"] == "节目先提出第一个中心问题。"
    assert result["boundary_decisions"][1]["merge_into_source_segment_id"] == "s1"
    assert [item["chapter_title"] for item in result["kept_boundaries"]] == [
        "第一个中心问题及其关键变化",
        "另一个独立问题与新的论证方向",
    ]
    assert result["diagnostic_only"] is True


@pytest.mark.parametrize(
    "mutate,match",
    [
        (lambda decisions: decisions.reverse(), "strictly increasing"),
        (
            lambda decisions: decisions[0].update(decision="merge", merge_into_source_index=0),
            "earlier kept",
        ),
        (
            lambda decisions: decisions[1].update(merge_into_source_index=3),
            "earlier kept",
        ),
        (
            lambda decisions: decisions[0].update(chapter_title="全球商业与科技动态"),
            "concrete chapter_title",
        ),
        (lambda decisions: decisions[1].update(source_index=9), "in-range integer source index"),
    ],
)
def test_boundary_plan_rejects_incomplete_or_unsafe_decisions(mutate, match):
    decisions = [
        _decision(
            0,
            title="第一个中心问题及其关键变化",
            role="core_question",
            basis="episode_start",
            reason="节目从这里正式提出第一个中心问题并开始展开。",
        ),
        {
            **_decision(
                2,
                decision="merge",
                reason="该转折只是前一问题的补充，没有形成新的阅读问题。",
            ),
            "merge_into_source_index": 0,
        },
    ]
    mutate(decisions)
    with pytest.raises(ValueError, match=match):
        validate_boundary_decision_plan({"boundary_decisions": decisions}, _anchors())


def test_boundary_plan_rejects_unknown_fields_instead_of_silently_dropping_audit_data():
    decision = _decision(
        0,
        title="第一个中心问题及其关键变化",
        role="core_question",
        basis="episode_start",
        reason="节目从这里正式提出第一个中心问题并开始展开。",
    )
    decision["source_excerpt"] = "节目先提出第一个中心问题。"

    with pytest.raises(ValueError, match="exact decision schema"):
        validate_boundary_decision_plan({"boundary_decisions": [decision]}, _anchors())


def test_boundary_plan_rejects_unknown_top_level_data():
    with pytest.raises(ValueError, match="only boundary_decisions"):
        validate_boundary_decision_plan(
            {"boundary_decisions": [], "topics": []},
            _anchors(),
        )
