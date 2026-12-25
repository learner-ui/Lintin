from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import httpx
import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from tests.api.support import seeded_client


def configured_client(tmp_path: Path, handler):
    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("fixture-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    response = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "fixture",
            "base_url": "https://provider.example/v1",
            "api_mode": "chat_completions",
            "model": "fixture",
            "enabled": True,
            "reasoning_effort": "default",
        },
    )
    assert response.status_code == 200
    return client


def streamed_response(texts=("本期讨论", "世界杯商业权益。[1]"), *, complete=True):
    frames = [{"id": "fixture", "choices": [{"delta": {"content": text}}]} for text in texts]
    if complete:
        frames.append(
            {
                "choices": [{"delta": {}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 30, "completion_tokens": 8},
            }
        )
    return httpx.Response(
        200,
        text="".join("data: " + json.dumps(item, ensure_ascii=False) + "\n\n" for item in frames),
        headers={"Content-Type": "text/event-stream"},
    )


def events(response):
    assert response.status_code == 200
    return [
        json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")
    ]


@pytest.mark.parametrize(
    "question", ["这一期节目主要讲了什么？", "Summarize this episode.", "它为什么重要？"]
)
def test_chat_reads_full_current_reader_without_search_index(tmp_path, question):
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return streamed_response()

    client = configured_client(tmp_path, handler)
    source = tmp_path / "data/transcripts/1.corrected.md"
    source.write_text("# 测试节目\n\n### 内容\n\n世界杯商业权益。\n\n末尾还讨论雨水回收。\n")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("DELETE FROM transcript_chunks")
    payload = events(
        client.post(
            "/api/ask/stream",
            json={
                "episode_id": 1,
                "question": question,
                "context": [{"role": "user", "content": "节目讨论了什么？"}],
            },
        )
    )
    assert [item["type"] for item in payload] == ["sources", "delta", "delta", "done"]
    assert {item["episode_id"] for item in payload[0]["citations"]} == {1}
    assert "雨水回收" in requests[0]["messages"][1]["content"]
    assert (
        "**您是否想了解：**\nA) 具体问题？\nB) 具体问题？" in requests[0]["messages"][0]["content"]
    )
    assert requests[0]["stream"] is True
    assert payload[-1]["result"]["answer"] == "本期讨论世界杯商业权益。[1]"
    assert payload[-1]["result"]["retrieval"]["coverage"] == "full_transcript"
    timing = payload[-1]["result"]["ai"]["usage"]["_stream"]
    assert timing["delta_count"] == 2
    assert 0 <= timing["first_delta_ms"] <= timing["last_delta_ms"]
    assert timing["last_delta_ms"] <= payload[-1]["result"]["ai"]["latency_ms"]
    runs = client.get("/api/ai/runs?episode_id=1").json()
    assert runs[0]["task"] == "episode_answer" and runs[0]["status"] == "SUCCEEDED"
    saved = client.get(f"/api/ai/runs/{runs[0]['id']}").json()
    assert saved["usage"]["_stream"] == timing
    assert saved["prompt_version"] == "episode-grounded-answer-v11-complete-qualified-facts"


def test_episode_stream_requires_current_scope(tmp_path):
    client = seeded_client(tmp_path)
    assert client.post("/api/ask/stream", json={"question": "这期讲什么？"}).status_code == 422


def test_disabled_provider_explains_local_precondition(tmp_path):
    client = seeded_client(tmp_path)
    payload = events(
        client.post("/api/ask/stream", json={"episode_id": 1, "question": "主要讲什么？"})
    )
    assert payload == [{"type": "error", "message": "请先在设置中启用文本模型，再与本集对话。"}]
    assert client.get("/api/ai/runs?episode_id=1").json() == []


def test_truncated_reply_is_error_and_audited_failure(tmp_path):
    client = configured_client(tmp_path, lambda request: streamed_response(complete=False))
    payload = events(
        client.post("/api/ask/stream", json={"episode_id": 1, "question": "主要讲什么？"})
    )
    assert payload[-1]["type"] == "error"
    assert not any(item["type"] == "done" for item in payload)
    runs = client.get("/api/ai/runs?episode_id=1").json()
    assert len(runs) == 1 and runs[0]["status"] == "FAILED"


def test_chat_uses_ai_corrected_reader_text_not_stale_chunks(tmp_path):
    requests = []

    def handler(request):
        requests.append(json.loads(request.content))
        return streamed_response()

    client = configured_client(tmp_path, handler)
    corrected = tmp_path / "data/transcripts/1.ai-corrected.md"
    corrected.write_text("# 测试节目\n\n### 当前内容\n\n最新审校原文：雨水回收系统投入使用。\n")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "INSERT INTO artifacts(episode_id,kind,path,status,created_at) VALUES(1,?,?,?,?)",
            ("transcript_corrected_ai", str(corrected), "succeeded", "2026-09-15"),
        )
    result = events(
        client.post("/api/ask/stream", json={"episode_id": 1, "question": "这期讲什么？"})
    )
    assert result[-1]["type"] == "done"
    assert "最新审校原文" in requests[0]["messages"][1]["content"]
    assert "国际足联计划" not in requests[0]["messages"][1]["content"]


def test_idle_stream_sends_comment_heartbeat(monkeypatch):
    import asyncio
    import time

    from podcast_news_lab.ask import streaming

    clock = iter(range(0, 1000, 11))
    from types import SimpleNamespace
    monkeypatch.setattr(streaming, "time", SimpleNamespace(monotonic=lambda: next(clock)))

    def run(emit):
        time.sleep(0.1)
        return {"answer": "done"}

    async def consume():
        return [frame async for frame in streaming.answer_events(run)]

    frames = asyncio.run(consume())
    assert frames[0] == ": keep-alive\n\n"
    assert '"type": "done"' in frames[-1]
