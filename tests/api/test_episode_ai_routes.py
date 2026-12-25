from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

import podcast_news_lab.web_api as web_api
from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.transcript_entity_resolution import EntitySearchResult
from podcast_news_lab.web_api import (
    build_knowledge_evidence_packet,
    knowledge_content_sections,
    parse_markdown_sections,
)
from tests.api.support import seeded_client


def test_episode_knowledge_accepts_headingless_corrected_transcript(tmp_path: Path) -> None:
    expected = {
        "summary": "节目讨论饮用水业务的经营变化及其影响。",
        "takeaways": ["节目从业务变化与市场环境两方面展开分析。"] * 5,
        "outline": [],
        "mindmap": {"name": "饮用水业务", "children": []},
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [
            {
                "section_title": "逐字稿正文",
                "summary_fact": "节目讨论饮用水业务的经营变化及其影响",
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
        "# 饮用水业务\n\n"
        "> version: corrected\n\n"
        "## 逐字稿\n\n"
        "主持人介绍饮用水业务的近期变化。\n\n"
        "随后讨论市场环境以及这项变化可能带来的影响。\n",
        encoding="utf-8",
    )
    before = corrected.read_bytes()

    response = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert response.status_code == 200
    assert corrected.read_bytes() == before
    assert len(requests) == 1
    assert '"required_sections": ["逐字稿正文"]' in requests[0]["input"]
    assert "主持人介绍饮用水业务的近期变化" in requests[0]["input"]


def test_knowledge_content_sections_rejects_truly_empty_transcript() -> None:
    _, sections = parse_markdown_sections("# 空稿\n\n## 逐字稿\n")
    assert knowledge_content_sections(sections) == []


def test_episode_knowledge_rejects_duplicate_running_input(tmp_path: Path) -> None:
    output = {
        "summary": "国际足联商业权益安排发生变化，并引发组织定位讨论。",
        "takeaways": [],
        "outline": [],
        "mindmap": {"name": "国际足联商业权益", "children": []},
        "keywords": [],
        "highlights": [],
        "qa": [],
        "coverage": [],
    }
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        chunk = {
            "id": "knowledge-stream-1",
            "choices": [{"delta": {"content": json.dumps(output, ensure_ascii=False)}}],
        }
        body = f"data: {json.dumps(chunk, ensure_ascii=False)}\n\ndata: [DONE]\n\n"
        return httpx.Response(
            200,
            content=body.encode(),
            headers={"content-type": "text/event-stream"},
        )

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
            "api_mode": "chat_completions",
            "model": "summary-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    first = client.post("/api/episodes/1/ai", json={"task": "knowledge"})
    assert first.status_code == 200
    assert first.json()["api_mode"] == "chat_completions_stream"
    assert requests[0]["stream"] is True

    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "UPDATE ai_runs SET status='RUNNING' WHERE id=?",
            (first.json()["run_id"],),
        )
    request_count = len(requests)

    duplicate = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert duplicate.status_code == 409
    assert duplicate.json()["detail"] == "本集相同内容正在生成，请等待当前任务完成，不要重复提交。"
    assert duplicate.headers["retry-after"] == "8"
    assert len(requests) == request_count


def test_episode_knowledge_hides_upstream_524_html(tmp_path: Path) -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(524, html="<html><title>524: A timeout occurred</title></html>")

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "AstrDark Grok",
            "base_url": "https://provider.example/v1",
            "api_mode": "chat_completions",
            "model": "grok-4.5",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )

    response = client.post("/api/episodes/1/ai", json={"task": "knowledge"})

    assert response.status_code == 503
    assert response.json()["detail"].startswith("第三方模型服务处理超时（524）")
    assert "<html>" not in response.text
    run = client.get("/api/ai/runs").json()[0]
    assert run["status"] == "FAILED"
    assert "524" in run["error_message"]


def test_knowledge_packet_keeps_episode_overview_and_section_order() -> None:
    packet = build_knowledge_evidence_packet(
        [
            {
                "title": "开场",
                "paragraphs": ["今天先了解两条商业动态，之后会讨论一个消费话题。"],
            },
            {
                "title": "第一条动态",
                "paragraphs": ["第一条动态发生变化，因为市场需求下降。"],
            },
            {
                "title": "深度话题",
                "paragraphs": ["深度话题解释了消费者为什么改变选择。"],
            },
        ],
        [
            {"title": "第一条动态", "start_seconds": 20.0},
            {"title": "深度话题", "start_seconds": 80.0},
        ],
    )

    assert [item["section_role"] for item in packet] == [
        "episode_overview",
        "content_section",
        "content_section",
    ]
    assert [item["section_order"] for item in packet] == [0, 1, 2]
    assert [item["title"] for item in packet if item["coverage_required"]] == [
        "第一条动态",
        "深度话题",
    ]


def test_episode_transcript_cleanup_publishes_ai_projection_without_overwriting_asr(
    tmp_path: Path,
) -> None:
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        output = {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": "国际足联计划重新讨论世界杯商业权益安排！",
                    "decision": "changed",
                    "changes": [
                        {
                            "source": "。",
                            "target": "！",
                            "type": "punctuation",
                            "confidence": 0.95,
                            "evidence": "episode_context",
                        }
                    ],
                }
            ]
        }
        return httpx.Response(200, json={"id": "cleanup-1", "output_text": json.dumps(output)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert configured.status_code == 200

    base_path = tmp_path / "data" / "transcripts" / "1.corrected.md"
    base_before = base_path.read_bytes()
    response = client.post(
        "/api/episodes/1/ai",
        json={"task": "cleanup"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["task"] == "transcript.cleanup"
    assert payload["changed_segments"] == 1
    assert payload["artifact_kind"] == "transcript_corrected_ai"
    assert requests[0]["model"] == "cleanup-model"
    assert "不得增加原稿没有的词" in requests[0]["instructions"]
    assert "当前逐字稿主要为中文" in requests[0]["instructions"]
    assert '"podcast_author": "测试作者"' in requests[0]["input"]
    assert '"show_notes": "节目说明"' in requests[0]["input"]
    assert base_path.read_bytes() == base_before

    detail = client.get("/api/episodes/1").json()
    assert "AI 忠实校订稿" in detail["transcript_markdown"]
    assert "国际足联计划重新讨论世界杯商业权益安排！" in detail["transcript_markdown"]
    assert detail["quality"]["corrected_sha256"] == payload["artifact_sha256"]
    assert any(
        item["kind"] == "transcript_corrected_ai" and item["status"] == "succeeded"
        for item in detail["artifacts"]
    )
    assert detail["ai"]["cleanup"]["task"] == "transcript.cleanup"


def test_cleanup_publishes_contextual_numbers_without_changing_raw(tmp_path: Path) -> None:
    source = "每公斤八块八，售价一万一，另一款二十点九九万元。两家公司。"

    def handler(request: httpx.Request) -> httpx.Response:
        request_body = json.loads(request.content)
        assert "不做全篇中文转阿拉伯数字" in request_body["instructions"]
        output = {
            "segments": [
                {
                    "segment_id": "1",
                    "corrected_text": source,
                    "decision": "unchanged",
                    "changes": [],
                }
            ]
        }
        return httpx.Response(200, json={"output_text": json.dumps(output)})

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
            "model": "cleanup-model",
            "enabled": True,
        },
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE segments SET text=? WHERE id=1", (source,))
    base_path = tmp_path / "data/transcripts/1.corrected.md"
    base_before = base_path.read_bytes()
    result = client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert result.status_code == 200
    assert result.json()["prompt_version"] == "transcript-cleanup-v8-contextual-number-notation"
    detail = client.get("/api/episodes/1").json()
    expected = "每公斤 8 块 8，售价 1 万 1，另一款 20.99 万元。两家公司。"
    assert expected in detail["transcript_markdown"]
    assert base_path.read_bytes() == base_before
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        assert connection.execute("SELECT text FROM segments WHERE id=1").fetchone()[0] == source
        chunks = connection.execute(
            "SELECT text FROM transcript_chunks WHERE source_layer='corrected'"
        ).fetchall()
        assert "20.99 万元" in "".join(row[0] for row in chunks)


def test_episode_transcript_cleanup_reuses_completed_batches_after_partial_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    fail_batch_two = True

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal fail_batch_two
        payload = json.loads(request.content)
        requests.append(payload)
        input_text = str(payload["input"])
        batch_index = int(input_text.split('"batch_index": ', 1)[1].split(",", 1)[0])
        if batch_index == 2 and fail_batch_two:
            fail_batch_two = False
            return httpx.Response(503, json={"error": {"message": "temporary fixture failure"}})
        start = input_text.index("<transcript_segments>") + len("<transcript_segments>\n")
        end = input_text.index("\n</transcript_segments>")
        source = json.loads(input_text[start:end])
        output = {
            "segments": [
                {
                    "segment_id": item["segment_id"],
                    "corrected_text": item["candidate_text"],
                    "decision": "unchanged",
                    "changes": [],
                }
                for item in source
            ]
        }
        return httpx.Response(
            200,
            json={"id": "cleanup-checkpoint", "output_text": json.dumps(output)},
        )

    def split_batches(segments: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
        items = [
            {
                "segment_id": str(segment["id"]),
                "start_seconds": float(segment["start_seconds"]),
                "end_seconds": float(segment["end_seconds"]),
                "speaker": segment.get("speaker"),
                "raw_text": str(segment["text"]),
                "candidate_text": str(segment["text"]),
            }
            for segment in segments
        ]
        return [[items[0]], [items[1]]]

    monkeypatch.setattr(web_api, "build_transcript_cleanup_batches", split_batches)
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
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO segments(episode_id, start_seconds, end_seconds, text, confidence)
            VALUES (1, 21.0, 30.0, '第二个测试片段。', 0.99)
            """
        )

    with pytest.raises(httpx.HTTPStatusError):
        client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert len(requests) == 2
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        first_success_id = connection.execute(
            """
            SELECT id FROM ai_runs
            WHERE episode_id=1 AND task='transcript.cleanup' AND status='SUCCEEDED'
              AND citations_json LIKE '%"batch_index": 1%'
            LIMIT 1
            """
        ).fetchone()[0]

    second = client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert second.status_code == 200
    assert len(requests) == 3
    assert len(second.json()["run_ids"]) == 2
    assert second.json()["run_ids"][0] == first_success_id
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        rows = connection.execute(
            """
            SELECT status, citations_json FROM ai_runs
            WHERE episode_id=1 AND task='transcript.cleanup'
            """
        ).fetchall()
    statuses_by_batch: dict[int, list[str]] = {}
    for status, citations_json in rows:
        batch_index = int(json.loads(citations_json)[0]["batch_index"])
        statuses_by_batch.setdefault(batch_index, []).append(status)
    assert statuses_by_batch[1] == ["SUCCEEDED"]
    assert sorted(statuses_by_batch[2]) == ["FAILED", "SUCCEEDED"]


def test_episode_transcript_cleanup_applies_only_web_verified_entity_candidates(
    tmp_path: Path,
) -> None:
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        input_text = str(requests[-1]["input"])
        start = input_text.index("<transcript_segments>") + len("<transcript_segments>\n")
        end = input_text.index("\n</transcript_segments>")
        source = json.loads(input_text[start:end])
        output = {
            "segments": [
                {
                    "segment_id": item["segment_id"],
                    "corrected_text": item["candidate_text"],
                    "decision": "unchanged",
                    "changes": [],
                }
                for item in source
            ],
            "entity_candidates": [
                {
                    "segment_id": source[0]["segment_id"],
                    "source_text": "思富兰",
                    "candidate_text": "丝芙兰",
                    "context_hint": "美妆集合店",
                    "confidence": 0.96,
                }
            ],
        }
        return httpx.Response(200, json={"id": "cleanup-entity", "output_text": json.dumps(output)})

    def entity_search(query: str, limit: int) -> list[EntitySearchResult]:
        assert "思富兰" in query
        assert "丝芙兰" in query
        assert limit == 5
        return [
            EntitySearchResult(
                title="丝芙兰中国门店",
                url="https://www.sephora.cn/",
                excerpt="丝芙兰美妆集合店",
            )
        ]

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
        entity_search=entity_search,
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "UPDATE segments SET text=? WHERE episode_id=?",
            ("思富兰中国结束合作", 1),
        )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert configured.status_code == 200

    response = client.post("/api/episodes/1/ai", json={"task": "cleanup"})

    assert response.status_code == 200
    payload = response.json()
    assert payload["applied_web_resolutions"][0]["target_text"] == "丝芙兰"
    assert payload["changed_segments"] == 1
    assert payload["web_evidence"][0]["status"] == "accepted"
    detail = client.get("/api/episodes/1").json()
    assert "丝芙兰中国结束合作" in detail["transcript_markdown"]


def test_episode_transcript_cleanup_uses_episode_author_context_without_search(
    tmp_path: Path,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        input_text = json.loads(request.content)["input"]
        start = input_text.index("<transcript_segments>") + len("<transcript_segments>\n")
        end = input_text.index("\n</transcript_segments>")
        source = json.loads(input_text[start:end])
        output = {
            "segments": [
                {
                    "segment_id": item["segment_id"],
                    "corrected_text": item["candidate_text"],
                    "decision": "unchanged",
                    "changes": [],
                }
                for item in source
            ],
            "entity_candidates": [
                {
                    "segment_id": source[0]["segment_id"],
                    "source_text": "生动活泼",
                    "candidate_text": "声动活泼",
                    "context_hint": "节目开场与播客署名",
                    "confidence": 0.96,
                }
            ],
        }
        return httpx.Response(
            200,
            json={"id": "cleanup-context", "output_text": json.dumps(output)},
        )

    def fail_if_called(_query: str, _limit: int) -> list[EntitySearchResult]:
        raise AssertionError("episode-author context should be sufficient")

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
        entity_search=fail_if_called,
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE podcasts SET author=? WHERE id=1", ("声动活泼",))
        connection.execute(
            "UPDATE segments SET text=? WHERE episode_id=?",
            ("这里是生动活泼的节目。", 1),
        )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    assert configured.status_code == 200

    response = client.post("/api/episodes/1/ai", json={"task": "cleanup"})

    assert response.status_code == 200
    payload = response.json()
    assert payload["applied_web_resolutions"][0]["status"] == "accepted_context"
    assert payload["applied_web_resolutions"][0]["target_text"] == "声动活泼"
    detail = client.get("/api/episodes/1").json()
    assert "声动活泼的节目" in detail["transcript_markdown"]


def test_episode_ai_review_is_advisory_and_does_not_modify_corrected_source(
    tmp_path: Path,
) -> None:
    expected = {
        "verdict": "needs_review",
        "limitations": ["未直接听音频"],
        "issues": [
            {
                "type": "heading",
                "severity": "medium",
                "corrected_quote": "国际足联讨论商业权益",
                "raw_quote": "国际足联计划",
                "suggestion": "回听确认标题",
                "reason": "原始 ASR 与标题边界不同",
                "start_seconds": 12.5,
                "needs_audio_review": True,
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
            "model": "review-model",
            "reasoning_effort": "high",
            "enabled": True,
        },
    )
    corrected = tmp_path / "data" / "transcripts" / "1.corrected.md"
    corrected.write_text(
        corrected.read_text(encoding="utf-8")
        + "\n"
        + ("这是不应发送的完整稿尾部。" * 100)
        + "PRIVATE_TAIL_SENTINEL\n",
        encoding="utf-8",
    )
    before = corrected.read_bytes()

    response = client.post("/api/episodes/1/ai", json={"task": "review"})

    assert response.status_code == 200
    assert response.json()["output"]["issues"][0]["needs_audio_review"] is True
    assert corrected.read_bytes() == before
    sent_input = requests[0]["input"]
    assert "bounded_high_risk_snippets" in sent_input
    assert '"full_transcript_sent": false' in sent_input
    assert "PRIVATE_TAIL_SENTINEL" not in sent_input
    assert "text" not in requests[0]
    detail = client.get("/api/episodes/1").json()
    assert detail["ai"]["review"]["output"]["verdict"] == "needs_review"
