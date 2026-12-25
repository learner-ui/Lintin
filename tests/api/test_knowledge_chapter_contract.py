import json
from pathlib import Path

import httpx
import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from tests.api.support import seeded_client


@pytest.mark.parametrize("chapter_count", [2, 5])
def test_knowledge_publication_preserves_authored_topics_without_forced_merging(
    tmp_path: Path, chapter_count: int
):
    chapters = [
        {
            "kind": "chapter", "name": f"Question {i}", "timestamp": None,
            "children": [
                {"name": f"Object {i}.{j}", "children": [f"Evidence {i}.{j}"]}
                for j in range(5)
            ],
        }
        for i in range(chapter_count)
    ]
    output = {
        "summary": "Source summary", "takeaways": [],
        "outline": [
            {"title": c["name"], "start_seconds": None, "preview": "Source context"}
            for c in chapters
        ],
        "mindmap": {"name": "Source", "children": chapters},
        "keywords": [], "highlights": [], "qa": [], "coverage": [],
    }
    observed_systems = []

    def handler(request):
        payload = json.loads(request.content)
        observed_systems.append(payload["instructions"])
        return httpx.Response(200, json={"output_text": json.dumps(output)})

    client = seeded_client(
        tmp_path, secret_store=MemorySecretStore("test"), ai_transport=httpx.MockTransport(handler)
    )
    assert client.put("/api/ai/settings", json={
        "provider_name": "Fixture", "base_url": "https://provider.example/v1",
        "api_mode": "responses", "model": "fixture", "reasoning_effort": "default",
        "enabled": True,
    }).status_code == 200
    result = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert result.status_code == 200, result.text
    knowledge = client.get("/api/episodes/1").json()["ai"]["knowledge"]
    assert knowledge["output"]["mindmap"]["children"] == chapters
    assert knowledge["output"]["outline"] == output["outline"]
    assert knowledge["prompt_version"] == "episode-knowledge-v43-editorial-summary-compression"
    assert len(observed_systems) == 1
    assert "chapter 是宏观栏目或独立中心问题" in observed_systems[0]
    assert "不能套用新闻节目的两章结构" in observed_systems[0]
    assert "章内主题覆盖检查" in observed_systems[0]


@pytest.mark.parametrize("phase", ["single", "map", "reduce"])
def test_invalid_chapter_plan_is_audited_without_replacing_success(tmp_path: Path, phase: str):
    output = {
        "summary": "A saved summary",
        "takeaways": [],
        "outline": [{"title": "Topic", "start_seconds": None, "preview": "Preview"}],
        "mindmap": {
            "name": "Root",
            "children": [
                {
                    "kind": "chapter",
                    "name": "Topic",
                    "timestamp": None,
                    "children": [{"name": "Focus", "children": ["Fact"]}],
                }
            ],
        },
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }
    fail = False
    rejected_requests = []

    def handler(request):
        payload = json.loads(request.content)
        actual_phase = (
            "map"
            if "<knowledge_map_chunk>" in payload["input"]
            else "reduce"
            if "<knowledge_map_results>" in payload["input"]
            else "single"
        )
        result = output
        if fail and phase == actual_phase:
            rejected_requests.append(actual_phase)
            result = {**output, "outline": [{"title": "Unrelated", "preview": "Wrong"}]}
        return httpx.Response(200, json={"output_text": json.dumps(result)})

    client = seeded_client(
        tmp_path, secret_store=MemorySecretStore("test"), ai_transport=httpx.MockTransport(handler)
    )
    assert (
        client.put(
            "/api/ai/settings",
            json={
                "provider_name": "Fixture",
                "base_url": "https://provider.example/v1",
                "api_mode": "responses",
                "model": "fixture",
                "reasoning_effort": "default",
                "enabled": True,
            },
        ).status_code
        == 200
    )
    first = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert first.status_code == 200
    before = client.get("/api/episodes/1").json()["ai"]["knowledge"]
    fail = True
    if phase != "single":
        (tmp_path / "data/transcripts/1.corrected.md").write_text(
            "# Test\n\n### Discussion\n\n" + "A continuous discussion of the same topic. " * 5000,
            encoding="utf-8",
        )
    failed = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert failed.status_code == 502
    assert client.get("/api/episodes/1").json()["ai"]["knowledge"] == before
    runs = client.get("/api/ai/runs").json()
    task = {"single": "knowledge", "map": "knowledge.map", "reduce": "knowledge.reduce"}[phase]
    assert any(run["task"] == task and run["status"] == "FAILED" for run in runs)
    # Several distinct map chunks may already be in flight, but none is retried.
    assert len(rejected_requests) == len(
        [run for run in runs if run["task"] == task and run["status"] == "FAILED"]
    )
