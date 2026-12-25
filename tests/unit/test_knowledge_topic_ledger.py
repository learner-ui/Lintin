import pytest

from podcast_news_lab.episodes import knowledge_planning as planning
from podcast_news_lab.episodes.knowledge_topic_ledger import build_topic_coverage_ledger


def test_ledger_keeps_topic_identity_and_source_span_separate_from_fact_count():
    plan = {"outline": [{"chapter_role": "narrative_stage", "topics": [
        {"title": "阶段一", "focus": "独立问题", "source_segment_range": {
            "start_segment_id": "s1", "end_segment_id": "s2",
        }},
    ]}]}
    anchors = [{"segment_id": "s1", "text": "第一段"},
               {"segment_id": "s2", "text": "第二段"}]
    ledger = build_topic_coverage_ledger(plan, anchors)
    assert ledger == [{"chapter_index": 0, "topic_index": 0, "title": "阶段一",
                       "focus": "独立问题", "source_segment_ids": ["s1", "s2"],
                       "source_character_count": 6, "chapter_role": "narrative_stage"}]


def test_ledger_rejects_missing_or_reversed_support():
    base = {"outline": [{"topics": [{"title": "x", "focus": "y",
                                       "source_segment_range": {"start_segment_id": "s2",
                                                                 "end_segment_id": "s1"}}]}]}
    with pytest.raises(ValueError):
        build_topic_coverage_ledger(base, [{"segment_id": "s1", "text": "a"},
                                           {"segment_id": "s2", "text": "b"}])


def test_ledger_accepts_server_owned_ordinal_ranges():
    plan = {"outline": [{"topics": [{"title": "x", "focus": "y",
                                       "support_source_range": {
                                           "start_source_index": 1,
                                           "end_source_index": 2,
                                       }}]}]}
    anchors = [{"source_index": 0, "segment_id": "s0", "text": "ignore"},
               {"source_index": 1, "segment_id": "s1", "text": "one"},
               {"source_index": 2, "segment_id": "s2", "text": "two"}]
    ledger = build_topic_coverage_ledger(plan, anchors)
    assert ledger[0]["source_segment_ids"] == ["s1", "s2"]
    assert ledger[0]["source_character_count"] == 6


def test_ledger_is_present_in_final_renderer_prompt_before_provider_call(monkeypatch):
    class SeenLedger(Exception):
        pass

    plan = {"outline": [{"title": "章", "preview": "预览", "anchor_index": 0,
                         "topics": [{"title": "主题", "focus": "焦点", "anchor_index": 0}]}]}
    monkeypatch.setattr(planning, "build_topic_coverage_ledger",
                        lambda *_args, **_kwargs: [{"topic_index": 0, "title": "主题"}])

    def run_ai(**kwargs):
        if kwargs["task"] == "knowledge.plan":
            return {"run_id": "plan", "output": kwargs["output_validator"](plan)}
        if kwargs["task"] == "knowledge":
            assert "topic_coverage_ledger" in kwargs["user"]
            raise SeenLedger
        raise AssertionError(kwargs["task"])

    service = planning.PlannedKnowledgeGeneration(
        run_ai, "原文", outline_first=True, topic_ledger=True
    )
    with pytest.raises(SeenLedger):
        service(
            task="knowledge", episode_id=1, provider_id=7,
            citations=[{"transcript_language": "zh", "transcript_anchors": [{"start_seconds": 0}]}],
            output_validator=lambda output: output,
        )
