from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.episodes.translation_mindmap import mindmap_nodes
from tests.api.support import seeded_client


@pytest.mark.parametrize("missing_nodes", [0, 3])
def test_episode_translation_is_user_triggered_whole_context_and_persisted(
    tmp_path: Path,
    missing_nodes: int,
) -> None:
    knowledge = {
        "summary": "节目围绕国际足联商业权益展开。",
        "takeaways": ["商业化安排引发组织定位争议。"],
        "outline": [
            {
                "title": "商业权益与组织定位",
                "start_seconds": 12.5,
                "preview": "节目介绍商业权益安排及其争议。",
            }
        ],
        "mindmap": {
            "name": "国际足联商业权益",
            "children": [
                {
                    "name": "商业权益与组织定位",
                    "timestamp": 12.5,
                    "children": [{"name": "组织定位", "children": ["组织职责", "组织定位争议"]}],
                }
            ],
        },
        "keywords": [
            {
                "keyword": "商业权益",
                "explanation": "本集讨论的核心安排。",
                "source_quote": "国际足联讨论商业权益",
                "start_seconds": 12.5,
            }
        ],
        "highlights": [
            {"text": "国际足联讨论商业权益", "start_seconds": 12.5, "reason": "核心事实"}
        ],
        "qa": [
            {
                "question": "为什么会引发争议？",
                "answer": "因为商业安排与组织定位存在张力。",
                "source_quote": "国际足联讨论商业权益",
                "start_seconds": 12.5,
            }
        ],
        "coverage": [],
    }
    requests: list[dict[str, Any]] = []
    translation_expected: dict[str, Any] | None = None

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        requests.append(payload)
        if "播客导图翻译校对器" in payload.get("instructions", ""):
            assert translation_expected is not None
            inventory = json.loads(
                payload["input"].split("<missing_nodes>\n")[1].split("\n</missing_nodes>")[0]
            )
            translated_nodes = mindmap_nodes(translation_expected["mindmap"])
            ids = {node["id"] for node in inventory}
            return httpx.Response(
                200,
                json={
                    "output_text": json.dumps(
                        {"mindmap_nodes": [node for node in translated_nodes if node["id"] in ids]}
                    )
                },
            )
        if "你是播客整集翻译器" in payload.get("instructions", ""):
            assert translation_expected is not None
            translated = dict(translation_expected)
            if translated.get("mindmap", {}).get("children"):
                translated["mindmap_nodes"] = mindmap_nodes(translated.pop("mindmap"))
                if missing_nodes:
                    translated["mindmap_nodes"] = translated["mindmap_nodes"][:-missing_nodes]
            return httpx.Response(200, json={"output_text": json.dumps(translated)})
        return httpx.Response(200, json={"output_text": json.dumps(knowledge)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
    )
    provider = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "translation-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    ).json()
    assert (
        client.post(
            "/api/episodes/1/ai",
            json={"task": "knowledge", "provider_id": provider["id"]},
        ).status_code
        == 200
    )

    detail = client.get("/api/episodes/1").json()
    translation_expected = {
        "language_code": "ja",
        "language_label": "日本語",
        "summary": "番組はFIFAの商業権を扱う。",
        "takeaways": ["商業化の仕組みは組織の位置づけをめぐる論争を招いた。"],
        "outline": [
            {
                "title": "商業権と組織の位置づけ",
                "preview": "番組は商業権の仕組みと論争を紹介する。",
            }
        ],
        "mindmap": {
            "name": "FIFAの商業権",
            "children": [
                {
                    "name": "商業化の仕組み",
                    "timestamp": 999,
                    "children": [
                        {
                            "name": "組織の位置づけ",
                            "children": [
                                "組織の責務",
                                {"name": "組織の位置づけ論争", "children": None},
                            ],
                        }
                    ],
                }
            ],
        },
        "keywords": [{"keyword": "商業権", "explanation": "本編の中心的な仕組み。"}],
        "highlights": [{"text": "FIFAは商業権を議論する", "reason": "中心的な事実"}],
        "qa": [
            {
                "question": "なぜ論争になったのか？",
                "answer": "商業的な仕組みと組織の位置づけに緊張があるため。",
            }
        ],
        "transcript": [
            {"sentence_id": str(item["id"]), "text": f"訳文：{item['text']}"}
            for item in detail["sentences"]
            if str(item.get("text") or "").strip()
        ],
    }

    before = len(requests)
    initial = client.get("/api/episodes/1/translations")
    assert initial.status_code == 200
    assert len(requests) == before
    assert {item["language_code"] for item in initial.json()} == {
        "en",
        "zh-Hans",
        "zh-Hant",
        "ja",
        "ko",
    }
    japanese = next(item for item in initial.json() if item["language_code"] == "ja")
    assert japanese["status"] == "MISSING"

    response = client.post(
        "/api/episodes/1/translations",
        json={"language_code": "ja", "provider_id": provider["id"]},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "SUCCEEDED"
    assert payload["short_code"] == "JP"
    assert payload["output"]["summary"] == translation_expected["summary"]
    assert payload["output"]["mindmap"]["children"][0]["timestamp"] == 12.5
    assert payload["output"]["mindmap"]["children"][0]["children"] == [
        {
            "name": "組織の位置づけ",
            "children": [
                "組織の責務",
                "組織の位置づけ論争",
            ],
        }
    ]
    assert "利用整集上下文统一专有名词" in requests[before]["instructions"]
    assert "episode_translation_source" in requests[before]["input"]
    assert "mindmap_node_inventory" in requests[before]["input"]
    assert '"sentence_id":"' in requests[before]["input"]
    assert "description" not in requests[before]["input"]

    ready = client.get("/api/episodes/1/translations").json()
    japanese = next(item for item in ready if item["language_code"] == "ja")
    assert japanese["status"] == "SUCCEEDED"
    assert japanese["prompt_version"] == "episode-translation-v4-complete-inventory"
    assert japanese["output"]["transcript"] == translation_expected["transcript"]
    assert len(requests) == before + 1 + bool(missing_nodes)

    run = client.get(f"/api/ai/runs/{japanese['run_id']}").json()
    assert run["task"] == "episode_translation_ja"
    assert run["citations"][0]["translation_scope"].endswith("without_shownotes")

    # Missing mindmap nodes must not be accepted as a completed translation.
    translation_expected = {"summary": "Translated", "mindmap": {}}
    response = client.post(
        "/api/episodes/1/translations",
        json={"language_code": "en", "provider_id": provider["id"]},
    )
    assert response.status_code >= 400
    english = next(
        item
        for item in client.get("/api/episodes/1/translations").json()
        if item["language_code"] == "en"
    )
    assert english["status"] == "FAILED"
    assert "output" not in english
