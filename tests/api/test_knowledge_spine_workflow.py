import json
import sqlite3
from pathlib import Path

import httpx
import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from tests.api.support import seeded_client


def copyedited_fixture(prompt_input):
    items = json.loads(prompt_input.split("<items>\n")[1].split("\n</items>")[0])
    return {"edits": [
        {"id": item["id"], "changes": [], "content": item["draft"],
         "source_indices": item.get("source_indices", item.get("focus_source_indices"))
         or [item["source"][0]["source_index"]]}
        for item in items
    ]}


@pytest.mark.parametrize("speech_cleanup", [False, True, "faithful"])
def test_gemini_knowledge_uses_shared_spine_before_rendering(tmp_path: Path, speech_cleanup):
    original_source = "国际足联计划重新讨论世界杯商业权益安排。"
    if speech_cleanup:
        original_source = "嗯，国际足联计划重新讨论世界杯商业权益安排。"
    expected_display = "国际足联计划重新讨论世界杯商业权益安排。"
    if speech_cleanup == "faithful":
        original_source = "这里说的是国际足联，嗯，他们计划重新讨论世界杯商业权益安排。"
    plan = {
        "chapters": [
            {
                "title": "世界杯商业权益重新进入讨论",
                "start_source_index": 0,
                "end_source_index": 0,
                "topics": [
                    {
                        "title": "国际足联调整商业权益安排",
                        "focus": "商业权益变化",
                        "summary_sentence": (
                            "国际足联重新讨论世界杯商业权益安排，商业合作方式因此成为关注重点"
                        ),
                        "start_source_index": 0,
                        "end_source_index": 0,
                    }
                ],
            }
        ]
    }
    rendered = {
        "summary": "国际足联重新讨论世界杯商业权益安排。",
        "summary_source_indices": [0],
        "takeaways": [{"text": "世界杯商业权益安排可能出现新的变化", "source_indices": [0]}],
        "mindmap": {
            "name": "wrong model root",
            "children": [
                {
                    "chapter_index": 0,
                    "children": [
                        {
                            "topic_index": 0,
                            "children": [
                                {
                                    "name": "商业权益进入重新讨论阶段",
                                    "source_quote": "国际足联计划重新讨论世界杯商业权益安排。",
                                }
                            ],
                        }
                    ],
                }
            ],
        },
        "keywords": [],
        "highlights": [{
            "quote": "国际足联计划重新讨论世界杯商业权益安排。",
            "reason": "合作安排仍处于计划阶段。",
            "source_indices": [0],
        }],
        "qa": [],
        "coverage": [],
    }
    calls: list[str] = []

    plan["editorial_profile"] = {"format": "news_digest", "reason": "本集包含商业消息"}
    plan["chapters"][0]["preview"] = (
        "国际足联重新讨论世界杯商业权益安排，商业合作方式因此成为关注重点。"
    )
    fact = rendered["mindmap"]["children"][0]["children"][0]["children"][0]
    fact.pop("source_quote")
    fact["source_indices"] = [0]
    rendered["chapter_previews"] = [plan["chapters"][0]["preview"]]

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        prompt_input = str(payload["input"])
        if "<items>" in prompt_input:
            calls.append("edit")
            output = copyedited_fixture(payload["input"])
            for edit in output["edits"]:
                if edit["id"] == "highlights/0":
                    edit["content"] = {
                        "quote": original_source,
                        "display_quote": expected_display,
                        "reason": "合作安排仍处于计划阶段。",
                    }
        elif "<locked_spine>" not in prompt_input:
            calls.append("plan")
            output = plan
        else:
            calls.append("summary" if "summary_source_indices" in payload["instructions"]
                         and "不生成其它六类" in payload["instructions"] else "draft")
            output = rendered
        return httpx.Response(200, json={"output_text": json.dumps(output, ensure_ascii=False)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test"),
        ai_transport=httpx.MockTransport(handler),
    )
    if speech_cleanup:
        with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
            connection.execute("UPDATE segments SET text=? WHERE episode_id=1", (original_source,))
        (tmp_path / "data/transcripts/1.corrected.md").write_text(original_source)
        rendered["highlights"][0]["quote"] = original_source
    response = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Gemini fixture",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "gemini-fixture",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert response.status_code == 200, response.text

    response = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert response.status_code == 200, response.text
    assert calls == ["plan", "draft", "edit", "edit", "summary"]
    knowledge = client.get("/api/episodes/1").json()["ai"]["knowledge"]
    output = knowledge["output"]
    assert knowledge["prompt_version"] == (
        "episode-knowledge-spine-summary-v4-single-paragraph-300-350"
    )
    assert output["mindmap"]["name"] == "测试节目"
    assert output["outline"][0]["title"] == plan["chapters"][0]["title"]
    assert output["outline"][0]["preview"].endswith("关注重点。")
    assert output["mindmap"]["children"][0]["children"][0]["children"]
    highlight = output["highlights"][0]
    assert highlight["text"] == expected_display
    assert highlight["start_seconds"] == 12.5
    assert highlight["source_evidence"]["units"][0]["text"] == original_source
    assert highlight["source_evidence"]["display_span"] == [
        {"unit_index": 0, "start_character": 0, "end_character": len(original_source) - 1},
    ]
    assert highlight["source_evidence"]["display_span_coordinate"] == (
        "unit-text-unicode-codepoints-v1"
    )
    assert "quote_start" not in highlight and "quote_end" not in highlight
    if speech_cleanup:
        assert "嗯" in highlight["source_quote"]
        assert "display_quote" not in highlight
        assert highlight["source_evidence"]["display_rendition"]["text"] == expected_display
        assert highlight["source_evidence"]["display_rendition"]["kind"] == "faithful_edit"
    runs = client.get("/api/ai/runs").json()
    assert [run["task"] for run in runs[:5]] == [
        "knowledge", "knowledge.edit", "knowledge.edit", "knowledge.draft", "knowledge.plan",
    ]
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        edit_rows = connection.execute(
            "SELECT citations_json, prompt_version FROM ai_runs WHERE task='knowledge.edit'"
        ).fetchall()
        final_meta = json.loads(connection.execute(
            "SELECT citations_json FROM ai_runs WHERE task='knowledge'"
        ).fetchone()[0])[0]
    metadata = [json.loads(row[0])[0] for row in edit_rows]
    assert {m["batch_index"] for m in metadata} == {1, 2}
    assert all(m["batch_count"] == 2 for m in metadata)
    assert {(m["prompt_id"], row[1]) for m, row in zip(metadata, edit_rows, strict=True)} == {
        (
            "episode.knowledge.spine.edit",
            "episode-knowledge-spine-edit-v16-dedicated-highlight-copyedit",
        ),
        (
            "episode.knowledge.highlights.edit",
            "episode-knowledge-highlights-edit-v25-faithful-voice-and-scope",
        ),
    }
    assert next(m for m in metadata if m["prompt_id"] == "episode.knowledge.highlights.edit")[
        "item_ids"
    ] == ["highlights/0"]
    assert {(run["prompt_id"], run["prompt_version"]) for run in final_meta["copyedit_runs"]} == {
        (m["prompt_id"], row[1]) for m, row in zip(metadata, edit_rows, strict=True)
    }


def test_gemini_render_retry_reuses_successful_plan(tmp_path: Path):
    plan = {
        "chapters": [
            {
                "title": "世界杯商业权益重新进入讨论",
                "start_source_index": 0,
                "end_source_index": 0,
                "topics": [
                    {
                        "title": "国际足联调整商业权益安排",
                        "focus": "商业权益变化",
                        "summary_sentence": "国际足联重新讨论世界杯商业权益安排",
                        "start_source_index": 0,
                        "end_source_index": 0,
                    }
                ],
            }
        ]
    }
    rendered = {
        "summary": "国际足联重新讨论世界杯商业权益安排。",
        "summary_source_indices": [0],
        "takeaways": [{"text": "世界杯商业权益安排可能出现新的变化", "source_indices": [0]}],
        "mindmap": {
            "name": "ignored",
            "children": [
                {
                    "chapter_index": 0,
                    "children": [
                        {
                            "topic_index": 0,
                            "children": [{"name": "商业权益进入重新讨论阶段"}],
                        }
                    ],
                }
            ],
        },
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }
    calls: list[str] = []
    render_attempt = 0

    plan["editorial_profile"] = {"format": "news_digest", "reason": "本集包含商业消息"}
    plan["chapters"][0]["preview"] = "国际足联重新讨论世界杯商业权益安排。"
    rendered["mindmap"]["children"][0]["children"][0]["children"][0]["source_indices"] = [0]
    rendered["chapter_previews"] = [plan["chapters"][0]["preview"]]

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal render_attempt
        payload = json.loads(request.content)
        prompt_input = str(payload["input"])
        if "<items>" in prompt_input:
            calls.append("edit")
            output = copyedited_fixture(payload["input"])
        elif "<locked_spine>" not in prompt_input:
            calls.append("plan")
            output = plan
        elif "不生成其它六类" in payload["instructions"]:
            calls.append("final")
            render_attempt += 1
            output = {"invalid": True} if render_attempt <= 2 else rendered
        else:
            calls.append("draft")
            output = rendered
        return httpx.Response(200, json={"output_text": json.dumps(output, ensure_ascii=False)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test"),
        ai_transport=httpx.MockTransport(handler),
    )
    response = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Gemini fixture",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "gemini-fixture",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert response.status_code == 200, response.text

    first = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert first.status_code >= 400
    second = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert second.status_code == 200, second.text
    assert calls == ["plan", "draft", "edit", "final", "final", "final"]
