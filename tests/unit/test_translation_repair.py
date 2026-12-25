import json
from copy import deepcopy

import httpx
import pytest

from podcast_news_lab.accounts.ai_feature_billing import BilledAIFeature
from podcast_news_lab.episodes.translation_mindmap import mindmap_nodes
from podcast_news_lab.episodes.translation_output import translated_fields
from podcast_news_lab.episodes.translation_repair import repair_mindmap_labels
from podcast_news_lab.episodes.translation_service import EpisodeTranslationService
from podcast_news_lab.prompts.registry import get_prompt


def source_and_output():
    tree = {
        "name": "节目标题",
        "children": [
            {
                "name": f"章节{n}",
                "timestamp": n * 60,
                "kind": "chapter",
                "children": [f"本章事实{i}" for i in range(15)],
            }
            for n in range(3)
        ],
    }
    source = {
        "episode": {"title": "完整节目的上下文"},
        "knowledge": {
            "summary": "节目摘要",
            "takeaways": ["核心要点"],
            "outline": [{"title": "章节标题", "preview": "章节描述"}],
            "mindmap": tree,
            "keywords": [],
            "highlights": [],
            "qa": [],
        },
        "transcript": [{"sentence_id": str(i), "text": f"原文句子{i}"} for i in range(1, 210)],
    }
    output = {
        "summary": "Episode summary",
        "takeaways": ["Key fact"],
        "outline": [{"title": "Chapter", "preview": "Chapter description"}],
        "mindmap_nodes": [
            {"id": x["id"], "text": f"Translation {x['id']}"} for x in mindmap_nodes(tree)
        ],
        "keywords": [],
        "highlights": [],
        "qa": [],
        "transcript": [{"sentence_id": i, "text": f"Sentence {i}"} for i in range(1, 210)],
    }
    return source, output


@pytest.mark.parametrize("returned", [18, 34, 49])
def test_real_failure_shapes_repair_only_missing_nodes_with_whole_context(returned):
    source, output = source_and_output()
    output["mindmap_nodes"] = output["mindmap_nodes"][:returned]
    before = deepcopy(output)
    calls = []

    def run(**request):
        calls.append(request)
        assert request["provider_id"] == 7
        assert json.dumps(source, ensure_ascii=False) in request["user"]
        ids = request["citations"][0]["repair_node_ids"]
        assert len(ids) <= 16
        result = {"mindmap_nodes": [{"id": i, "text": f"Repaired {i}"} for i in reversed(ids)]}
        return {"output": request["output_validator"](result)}

    repaired = repair_mindmap_labels(
        output,
        source=source,
        source_json=json.dumps(source, ensure_ascii=False),
        language_code="en",
        language_label="English",
        provider_id=7,
        episode_id=1,
        source_meta={"translation_request_id": "test-request"},
        get_prompt=get_prompt,
        run_ai=run,
    )
    valid = EpisodeTranslationService.validate_output(
        repaired, source=source, language_code="en", language_label="English"
    )
    assert len(calls) == {18: 2, 34: 1, 49: 0}[returned]
    assert len(mindmap_nodes(valid["mindmap"])) == 49
    assert valid["mindmap"]["children"][2]["timestamp"] == 120
    assert len(valid["transcript"]) == 209
    assert valid["transcript"][-1] == {"sentence_id": "209", "text": "Sentence 209"}
    assert output == before  # Immutable initial response and source-owned metadata.


@pytest.mark.parametrize("failure", ["missing", "duplicate", "unknown", "empty", "source"])
def test_transcript_coverage_never_uses_positional_or_source_fallback(failure):
    source, output = source_and_output()
    if failure == "missing":
        output["transcript"].pop()
    elif failure == "duplicate":
        output["transcript"][-1]["sentence_id"] = 1
    elif failure == "unknown":
        output["transcript"][-1]["sentence_id"] = 999
    elif failure == "empty":
        output["transcript"][-1]["text"] = ""
    else:
        output["transcript"][-1]["text"] = source["transcript"][-1]["text"]
    with pytest.raises(ValueError):
        translated_fields(output, source, "en")


def test_transcript_order_is_reconstructed_from_exact_ids():
    source, output = source_and_output()
    output["transcript"].reverse()
    result = translated_fields(output, source, "en")
    assert result["transcript"][0] == {"sentence_id": "1", "text": "Sentence 1"}
    output["outline"] = []
    with pytest.raises(ValueError, match="outline"):
        translated_fields(output, source, "en")


def test_archived_numeric_id_comma_is_normalized_without_guessing_or_alias_collision():
    source, output = source_and_output()
    output["transcript"][84]["sentence_id"] = "85,"
    assert translated_fields(output, source, "en")["transcript"][84] == {
        "sentence_id": "85",
        "text": "Sentence 85",
    }
    output["transcript"][85]["sentence_id"] = "85,"
    with pytest.raises(ValueError, match="duplicate"):
        translated_fields(output, source, "en")
    output["transcript"][85]["sentence_id"] = "999,"
    with pytest.raises(ValueError, match="unknown"):
        translated_fields(output, source, "en")


@pytest.mark.parametrize("failure", [None, "missing", "unknown", "timeout", "bad_transcript"])
def test_service_completion_and_refund_cover_entire_repair(failure):
    source, output = source_and_output()
    output["mindmap_nodes"] = output["mindmap_nodes"][:18]
    if failure == "bad_transcript":
        output["transcript"].pop()
    calls, charges, refunds = [], [], []

    def run(**request):
        calls.append(request["task"])
        if request["task"] == "episode_translation_en":
            response = output
        else:
            if failure == "timeout":
                raise httpx.ReadTimeout("lost response")
            ids = request["citations"][0]["repair_node_ids"]
            response = {"mindmap_nodes": [{"id": i, "text": f"Repair {i}"} for i in ids]}
            if failure == "missing":
                response["mindmap_nodes"].pop()
            elif failure == "unknown":
                response["mindmap_nodes"][0]["id"] = "wrong"
        return {"output": request["output_validator"](response)}

    service = EpisodeTranslationService(
        None,
        episode_detail=lambda *a, **k: {},
        episode_exists=lambda *_: True,
        get_prompt=get_prompt,
        run_ai=run,
        provider_profile=lambda: {"id": 7},
    )
    service.source = lambda _: (source, json.dumps(source, ensure_ascii=False), {})

    def meter():
        charges.append(1)
        return lambda: refunds.append(1)

    billed = BilledAIFeature(service, method="translate", meter=meter)
    if failure:
        with pytest.raises((ValueError, httpx.ReadTimeout)):
            billed.translate(1, language_code="en", provider_id=None)
        assert refunds == [1]
        assert len(calls) == (1 if failure == "bad_transcript" else 2)
    else:
        assert billed.translate(1, language_code="en", provider_id=None)["status"] == "SUCCEEDED"
        assert len(calls) == 3 and not refunds
    assert charges == [1]


def test_duplicate_nodes_and_repair_budget_fail_before_extra_calls():
    source, output = source_and_output()

    def no_call(**_):
        raise AssertionError("must not call provider")

    def repair():
        return repair_mindmap_labels(
            output,
            source=source,
            source_json="{}",
            language_code="en",
            language_label="English",
            provider_id=1,
            episode_id=1,
            source_meta={},
            get_prompt=get_prompt,
            run_ai=no_call,
        )

    output["mindmap_nodes"][-1] = output["mindmap_nodes"][0]
    with pytest.raises(ValueError, match="duplicate"):
        repair()
    source["knowledge"]["mindmap"]["children"] += ["缺失节点"] * 100
    output["mindmap_nodes"] = []
    with pytest.raises(ValueError, match="limit"):
        repair()
