"""Canonical time mapping, paid-call boundary, and invalid selection rejection."""

import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from podcast_news_lab.library.clip_boundary_api import create_clip_boundary_router
from podcast_news_lab.library.clip_boundary_service import ClipBoundaryService
from podcast_news_lab.prompts.registry import get_prompt


class Runs:
    def __init__(self, output=None):
        self.output = {"complete": True, **(output or {"start_id": 27, "end_id": 34})}
        self.calls = []
        self.cached = []
        self.providers = SimpleNamespace(configured=lambda **_: SimpleNamespace(profile={}))
        self.store = SimpleNamespace(find_succeeded_by_input=lambda **_: self.cached)

    def run(self, **kwargs):
        self.calls.append(kwargs)
        return {"run_id": "boundary-run", "output": kwargs["output_validator"](self.output)}


def source():
    return [
        {
            "id": i,
            "text": f"source-{i}",
            "start_seconds": i * 4.0,
            "end_seconds": i * 4.0 + 3.0,
            "paragraph_id": str(i // 10),
        }
        for i in range(70)
    ]


def setup(output=None, sentences=None):
    runs = Runs(output)
    service = ClipBoundaryService(lambda _: {"sentences": sentences or source()}, runs)
    app = FastAPI()
    app.include_router(create_clip_boundary_router(service))
    return service, runs, TestClient(app)


def test_boundary_contains_anchor_uses_source_times_and_excludes_next_topic():
    service, runs, _ = setup()
    result = service.plan(6354, 30, 7)
    assert result == {"start_seconds": 108.0, "end_seconds": 139.0, "run_id": "boundary-run"}
    call = runs.calls[0]
    assert call["provider_id"] == 7 and call["task"] == "clip.boundary"
    assert call["audit_task"] == "clip_boundary"
    context = json.loads(call["user"].split("<context>\n")[1].split("\n</context>")[0])
    assert context["anchor_id"] == 30
    assert [s["id"] for s in context["sentences"]] == list(range(70))
    assert "paragraph_id" not in context["sentences"][0]
    assert get_prompt("clip.boundary").version == call["prompt_version"]


def test_boundary_can_cross_layout_paragraph_to_finish_same_topic_and_reuses_audit():
    service, runs, _ = setup({"start_id": 35, "end_id": 46})
    result = service.plan(6354, 41, 7)
    assert result["start_seconds"] == 140.0 and result["end_seconds"] == 187.0
    runs.cached = [{"id": "cached-run", "output_json": json.dumps(runs.output)}]
    assert service.plan(6354, 41, 7)["run_id"] == "cached-run"
    assert len(runs.calls) == 1


@pytest.mark.parametrize(
    "output",
    [
        {"start_id": 999, "end_id": 34},
        {"start_id": 34, "end_id": 27},
        {"start_id": 31, "end_id": 34},
        {"start_id": "27", "end_id": 34},
        {"start_id": 27, "end_id": True},
        {"start_seconds": 108, "end_seconds": 139},
    ],
)
def test_model_cannot_invent_timestamps_omit_anchor_or_leave_window(output):
    service, _, client = setup(output)
    response = client.post(
        "/api/episodes/6354/clip-range",
        json={
            "confirmed": True,
            "anchor_id": 30,
            "provider_id": 7,
        },
    )
    assert response.status_code == 422
    assert "start_seconds" not in response.json()


def test_reads_and_missing_confirmation_never_generate():
    _, runs, client = setup()
    assert client.get("/api/episodes/6354/clip-range").status_code == 405
    for confirmed in [False, "true", 1]:
        assert (
            client.post(
                "/api/episodes/6354/clip-range",
                json={
                    "confirmed": confirmed,
                    "anchor_id": 30,
                    "provider_id": 7,
                },
            ).status_code
            == 422
        )
    assert not runs.calls
    assert (
        client.post(
            "/api/episodes/6354/clip-range",
            json={
                "confirmed": True,
                "anchor_id": 999,
                "provider_id": 7,
            },
        ).status_code
        == 400
    )
    assert not runs.calls


def test_provider_failure_is_safe_and_does_not_fallback_or_retry():
    _, runs, client = setup()

    def fail(**kwargs):
        runs.calls.append(kwargs)
        raise RuntimeError("secret-provider-response")

    runs.run = fail
    response = client.post(
        "/api/episodes/6354/clip-range",
        json={
            "confirmed": True,
            "anchor_id": 30,
            "provider_id": 7,
        },
    )
    assert response.status_code == 502
    assert "secret" not in response.text
    assert len(runs.calls) == 1


def test_invalid_source_time_is_rejected():
    sentences = source()
    sentences[31]["start_seconds"] = float("nan")
    service, _, _ = setup(sentences=sentences)
    with pytest.raises(ValueError, match="timestamps"):
        service.plan(6354, 30, 7)


def test_valid_source_ids_cannot_select_more_than_ten_minutes():
    sentences = source()
    for sentence in sentences:
        sentence["start_seconds"] = sentence["id"] * 25.0
        sentence["end_seconds"] = sentence["id"] * 25.0 + 3.0
    service, _, _ = setup({"start_id": 18, "end_id": 42}, sentences)
    with pytest.raises(ValueError, match="ten-minute"):
        service.plan(6354, 30, 7)


@pytest.mark.parametrize("complete", [False, None, "true", 1])
def test_incomplete_or_nonboolean_completeness_is_rejected(complete):
    _, runs, client = setup({"start_id": 27, "end_id": 34, "complete": complete})
    response = client.post(
        "/api/episodes/6354/clip-range",
        json={
            "confirmed": True,
            "anchor_id": 30,
            "provider_id": 7,
        },
    )
    assert response.status_code == 422
    assert len(runs.calls) == 1


def test_speaker_turns_and_window_edges_are_preserved():
    sentences = source() + [
        {
            "id": i,
            "text": str(i),
            "start_seconds": i * 4.0,
            "end_seconds": i * 4.0 + 3.0,
            "speaker": "B",
        }
        for i in range(70, 150)
    ]
    sentences[70]["speaker"] = "A"
    service, runs, _ = setup({"start_id": 70, "end_id": 73}, sentences)
    service.plan(1, 72, 7)
    context = json.loads(runs.calls[0]["user"].split("<context>\n")[1].split("\n</context>")[0])
    assert len(context["sentences"]) == 100
    assert context["has_before"] is True and context["has_after"] is True
    assert next(s for s in context["sentences"] if s["id"] == 70)["speaker"] == "A"
    assert next(s for s in context["sentences"] if s["id"] == 71)["speaker"] == "B"
