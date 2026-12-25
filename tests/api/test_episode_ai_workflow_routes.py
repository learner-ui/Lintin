from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

import podcast_news_lab.web_api as web_api
from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.web_api import JobManager
from tests.api.support import seeded_client


def test_episode_ai_pipeline_requires_confirmed_asr_before_using_provider(
    tmp_path: Path, monkeypatch
) -> None:
    captured: dict[str, Any] = {}

    def fake_launch(self, **kwargs):  # noqa: ANN001, ANN202
        del self
        captured.update(kwargs)
        return "pipeline-job"

    monkeypatch.setattr(JobManager, "launch", fake_launch)
    client = seeded_client(tmp_path, secret_store=MemorySecretStore("test-key"))
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "medium",
            "enabled": True,
        },
    )

    response = client.post(
        "/api/episodes/1/process",
        json={"mode": "draft", "include_ai": True},
    )

    assert response.status_code == 422
    assert captured == {}


@pytest.mark.parametrize("retrieval_mode", ["legacy", "v2"])
def test_episode_chat_uses_episode_prompt_scope_and_audit_task(
    tmp_path: Path, retrieval_mode: str
) -> None:
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": "resp-episode-chat",
                "output_text": "本集讨论了世界杯商业权益安排。[1]",
                "usage": {"input_tokens": 24, "output_tokens": 8},
            },
        )

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
        ask_retrieval_mode=retrieval_mode,
    )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "reasoning-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert configured.status_code == 200
    source = tmp_path / "data" / "transcripts" / "1.corrected.md"
    source.write_text(source.read_text() + "\n末尾还讨论雨水回收。\n")
    original_source = source.read_bytes()
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("DELETE FROM transcript_chunks")

    response = client.post(
        "/api/ask",
        json={
            "question": "本集为什么讨论世界杯商业权益？",
            "episode_id": 1,
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["retrieval"]["configured_mode"] == retrieval_mode
    assert payload["retrieval"]["active_pipeline"] == "episode_transcript"
    assert payload["retrieval"]["coverage"] == "full_transcript"
    assert payload["retrieval"]["run_id"] is None
    assert payload["citations"]
    assert {citation["episode_id"] for citation in payload["citations"]} == {1}
    assert any("雨水回收" in citation["text"] for citation in payload["citations"])
    assert len(requests) == 1
    assert "当前播客单集" in requests[0]["instructions"]
    assert "不引入其他节目、网页或自身知识" in requests[0]["instructions"]
    assert "雨水回收" in json.dumps(requests[0]["input"], ensure_ascii=False)
    runs = client.get("/api/ai/runs").json()
    assert runs[0]["task"] == "episode_answer"
    detail = client.get(f"/api/ai/runs/{runs[0]['id']}").json()
    assert detail["episode_id"] == 1
    assert detail["prompt_version"] == "episode-grounded-answer-v11-complete-qualified-facts"
    assert detail["retrieval_run_id"] == payload["retrieval"]["run_id"]
    assert detail["citations"] == payload["citations"]
    assert source.read_bytes() == original_source
    assert (tmp_path / "data" / "ai" / "1").is_dir()


def test_episode_knowledge_uses_full_grounded_transcript_and_archives_output(
    tmp_path: Path,
) -> None:
    expected = {
        "summary": "本集围绕国际足联商业权益展开，并说明其争议与影响。",
        "takeaways": ["国际足联的商业化安排引发组织定位争议。"] * 5,
        "outline": [
            {
                "title": "商业权益与组织定位",
                "start_seconds": 12.5,
                "preview": "节目介绍商业权益安排，并讨论由此引发的定位争议。",
            }
        ],
        "mindmap": {
            "name": "国际足联商业权益",
            "children": [
                {
                    "name": "商业权益与组织定位",
                    "timestamp": 12.5,
                    "children": [{"name": "组织商业化", "children": ["商业化安排引发定位争议"]}],
                }
            ],
        },
        "keywords": [],
        "highlights": [],
        "qa": [
            {
                "question": "为什么这一安排会引发争议？",
                "answer": "节目指出，争议来自商业化安排与组织原有定位之间的张力。",
                "source_quote": "国际足联讨论商业权益",
                "start_seconds": 12.5,
            }
        ],
        "coverage": [
            {
                "section_title": "国际足联讨论商业权益",
                "summary_fact": "国际足联商业权益引发组织定位争议",
                "takeaway_index": 0,
            }
        ],
    }
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(200, json={"output_text": json.dumps(expected)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "medium",
            "enabled": True,
        },
    )
    corrected = tmp_path / "data" / "transcripts" / "1.corrected.md"
    corrected.write_text(
        corrected.read_text(encoding="utf-8")
        + "\n普通补充句一。普通补充句二。普通补充句三。普通补充句四。"
        + "普通补充句五。绝不应发送的尾部句子。\n",
        encoding="utf-8",
    )
    before = corrected.read_bytes()

    response = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert response.status_code == 200
    assert response.json()["prompt_version"] == (
        "episode-knowledge-v43-editorial-summary-compression"
    )
    assert response.json()["output"]["qa"][0]["question"].startswith("为什么")
    assert corrected.read_bytes() == before
    assert (
        "必须包含 summary、takeaways、outline、mindmap、keywords、highlights、qa、coverage 八个键"
        in requests[0]["instructions"]
    )
    assert "只约束 summary 字段" in requests[0]["instructions"]
    assert "专业的播客摘要编辑" in requests[0]["instructions"]
    assert "高度概括性摘要" in requests[0]["instructions"]
    assert "在大约250个字符内" in requests[0]["instructions"]
    assert "230—280个字符" in requests[0]["instructions"]
    assert "最多不超过300个字符" in requests[0]["instructions"]
    assert "单主题深度节目" in requests[0]["instructions"]
    assert "多主题资讯节目" in requests[0]["instructions"]
    assert "讨论或访谈节目" in requests[0]["instructions"]
    assert "主题聚类" in requests[0]["instructions"]
    assert "不要求覆盖逐字稿中的全部内容" in requests[0]["instructions"]
    assert "从全部资讯中筛选影响范围最广" in requests[0]["instructions"]
    assert "高端汽车市场结构正在重构" in requests[0]["instructions"]
    assert "高校收购存量住房作为学生宿舍正成为趋势" in requests[0]["instructions"]
    assert "只有当节目属于日期明确的新闻早报或资讯汇总时" in requests[0]["instructions"]
    assert "summary 字段只写最终摘要正文" in requests[0]["instructions"]
    assert "5–8 条字符串" in requests[0]["instructions"]
    assert "每条 18–55 个字符" in requests[0]["instructions"]
    assert "不得写“依据”" in requests[0]["instructions"]
    assert "knowledge_scope.required_sections" in requests[0]["instructions"]
    assert "统计主体、指标名称和时间范围" in requests[0]["instructions"]
    assert "因果链必须保留方向" in requests[0]["instructions"]
    assert "不得把较弱表述强化" in requests[0]["instructions"]
    assert "淡出或减少参与不能改成离职、辞职或转任" in requests[0]["instructions"]
    assert "主持人、嘉宾和被引述者的观点必须标明为观点" in requests[0]["instructions"]
    assert "信息有歧义时使用较弱但准确的表述" in requests[0]["instructions"]
    assert "生成结束前静默检查主题聚类" in requests[0]["instructions"]
    assert "观点依据、人物选择或关键转折" in requests[0]["instructions"]
    assert "不得在答案中追加“依据：”" in requests[0]["instructions"]
    assert "不能混入 answer" in requests[0]["instructions"]
    assert "章节数没有固定配额" in requests[0]["instructions"]
    assert "chapter.name == outline.title" in requests[0]["instructions"]
    assert "子主题 -> 简洁事实/机制/结论" in requests[0]["instructions"]
    assert "full_corrected_transcript" in requests[0]["input"]
    assert '"coverage_mode": "whole_episode"' in requests[0]["input"]
    assert '"required_sections"' in requests[0]["input"]
    assert '"duration_seconds"' in requests[0]["input"]
    assert '"transcript_language": "zh-Hans"' in requests[0]["input"]
    assert '"podcast_author": "测试作者"' in requests[0]["input"]
    assert '"show_notes": "节目说明"' in requests[0]["input"]
    assert '"full_transcript_sent": true' in requests[0]["input"]
    assert "以下是完整忠实审校逐字稿" in requests[0]["input"]
    assert "绝不应发送的尾部句子" in requests[0]["input"]
    detail = client.get("/api/episodes/1").json()
    assert (
        detail["ai"]["knowledge"]["prompt_version"]
        == "episode-knowledge-v43-editorial-summary-compression"
    )
    assert detail["quality"]["workspace_ready"] is True
    assert detail["ai"]["knowledge"]["output"] == expected
    display = detail["ai"]["knowledge"]["display_output"]
    assert display["outline"][0]["title"] == display["mindmap"]["children"][0]["name"]
    assert display["outline"][0]["start_seconds"] == display["mindmap"]["children"][0]["timestamp"]
    assert "source_outline_index" not in detail["ai"]["knowledge"]["output"]["outline"][0]


def test_episode_knowledge_long_transcript_uses_bounded_map_reduce_without_resending_full_text(
    tmp_path: Path,
) -> None:
    expected = {
        "summary": "整集 map 结果被汇总为一个全局摘要。",
        "takeaways": ["map 结果保留了局部事实。"],
        "outline": [],
        "mindmap": {"name": "全局主题", "children": []},
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [
            {
                "section_title": "长节目正文",
                "summary_fact": "局部事实被汇总。",
                "takeaway_index": 0,
            }
        ],
    }
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        if "<knowledge_map_chunk>" in payload["input"]:
            return httpx.Response(
                200,
                json={
                    "output_text": json.dumps(
                        {
                            **expected,
                            "summary": "一个局部片段摘要。",
                            "coverage": [],
                        }
                    )
                },
            )
        assert "<knowledge_map_results>" in payload["input"]
        assert "<full_corrected_transcript>" not in payload["input"]
        assert "不可发送的长稿尾部证据" not in payload["input"]
        return httpx.Response(200, json={"output_text": json.dumps(expected)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "medium",
            "enabled": True,
        },
    )
    corrected = tmp_path / "data" / "transcripts" / "1.corrected.md"
    corrected.write_text(
        "# 测试节目\n\n### 长节目正文\n\n"
        + ("这是一个持续讨论市场变化与实际影响的事实句。" * 8_000)
        + "不可发送的长稿尾部证据。\n",
        encoding="utf-8",
    )

    response = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["task"] == "knowledge"
    assert payload["prompt_version"] == "episode-knowledge-v5-reduce-macro-topic-coverage"
    assert payload["map_chunk_count"] >= 2
    assert payload["reused_map_chunk_count"] == 0
    assert len(requests) == payload["map_chunk_count"] + 1
    map_requests = [item for item in requests if "<knowledge_map_chunk>" in item["input"]]
    reduce_requests = [item for item in requests if "<knowledge_map_results>" in item["input"]]
    assert len(map_requests) == payload["map_chunk_count"]
    assert len(reduce_requests) == 1
    assert all('"full_transcript_sent": false' in item["input"] for item in map_requests)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        tasks = [
            row[0]
            for row in connection.execute(
                "SELECT task FROM ai_runs WHERE episode_id=1 ORDER BY started_at, id"
            ).fetchall()
        ]
    assert tasks.count("knowledge.map") == payload["map_chunk_count"]
    assert tasks[-1] == "knowledge.reduce"


def test_episode_knowledge_map_reduce_reuses_completed_map_after_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    fail_once = True
    expected = {
        "summary": "汇总成功。",
        "takeaways": [],
        "outline": [],
        "mindmap": {"name": "主题", "children": []},
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal fail_once
        payload = json.loads(request.content)
        requests.append(payload)
        if "<knowledge_map_chunk>" in payload["input"]:
            chunk = json.loads(
                payload["input"]
                .split("<knowledge_map_chunk>\n", 1)[1]
                .split("\n</knowledge_map_chunk>", 1)[0]
            )
            if int(chunk["chunk_index"]) == 2 and fail_once:
                fail_once = False
                return httpx.Response(503, json={"error": {"message": "fixture failure"}})
            return httpx.Response(200, json={"output_text": json.dumps(expected)})
        return httpx.Response(200, json={"output_text": json.dumps(expected)})

    monkeypatch.setattr(web_api, "KNOWLEDGE_MAP_CHUNK_MAX_CHARS", 160_000)
    monkeypatch.setenv("PNLAB_KNOWLEDGE_MAP_WORKERS", "1")
    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    corrected = tmp_path / "data" / "transcripts" / "1.corrected.md"
    corrected.write_text(
        "# 测试节目\n\n### 长节目正文\n\n" + ("这是一个持续讨论市场变化的事实句。" * 9_500),
        encoding="utf-8",
    )

    first = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert first.status_code == 503
    assert len(requests) == 2

    second = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert second.status_code == 200
    assert second.json()["reused_map_chunk_count"] == 1
    assert len(requests) == 4
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        rows = connection.execute(
            "SELECT task, status FROM ai_runs WHERE episode_id=1 ORDER BY started_at, id"
        ).fetchall()
    assert [row for row in rows if row == ("knowledge.map", "SUCCEEDED")]
    assert ("knowledge.map", "FAILED") in rows
    assert rows[-1] == ("knowledge.reduce", "SUCCEEDED")


@pytest.mark.parametrize("failure_kind", ["transport", "chapter_identity"])
def test_episode_knowledge_reduce_failure_keeps_previous_successful_artifact(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    failure_kind: str,
) -> None:
    requests: list[dict[str, Any]] = []
    fail_reduce = False
    expected = {
        "summary": "第一次汇总成功。",
        "takeaways": [],
        "outline": [],
        "mindmap": {"name": "主题", "children": []},
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        if "<knowledge_map_chunk>" in payload["input"]:
            return httpx.Response(200, json={"output_text": json.dumps(expected)})
        if fail_reduce:
            if failure_kind == "chapter_identity":
                invalid = {**expected, "outline": [{"title": "A second chapter plan"}]}
                return httpx.Response(200, json={"output_text": json.dumps(invalid)})
            return httpx.Response(503, json={"error": {"message": "reduce fixture failure"}})
        return httpx.Response(200, json={"output_text": json.dumps(expected)})

    monkeypatch.setattr(web_api, "KNOWLEDGE_MAP_CHUNK_MAX_CHARS", 160_000)
    monkeypatch.setenv("PNLAB_KNOWLEDGE_MAP_WORKERS", "1")
    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "summary-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    corrected = tmp_path / "data" / "transcripts" / "1.corrected.md"
    corrected.write_text(
        "# 测试节目\n\n### 长节目正文\n\n" + ("这是一个持续讨论市场变化的事实句。" * 9_500),
        encoding="utf-8",
    )

    first = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert first.status_code == 200
    assert client.get("/api/episodes/1").json()["ai"]["knowledge"]["output"]["summary"] == (
        "第一次汇总成功。"
    )
    fail_reduce = True

    failed = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert failed.status_code == (503 if failure_kind == "transport" else 502)
    assert (
        len([request for request in requests if "<knowledge_map_results>" in request["input"]]) == 2
    )
    detail = client.get("/api/episodes/1").json()
    assert detail["ai"]["knowledge"]["output"]["summary"] == "第一次汇总成功。"
    assert detail["quality"]["workspace_ready"] is True
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        statuses = connection.execute(
            "SELECT status FROM ai_runs WHERE episode_id=1 AND task='knowledge.reduce' "
            "ORDER BY started_at"
        ).fetchall()
    assert statuses == [("SUCCEEDED",), ("FAILED",)]
