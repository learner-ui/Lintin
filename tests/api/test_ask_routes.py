from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.web_api import create_app
from tests.api.support import seeded_client


def test_ask_falls_back_to_meaningful_query_fragments(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/ask",
        json={"question": "国际足联为什么出售世界杯权益？", "limit": 5},
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["retrieval"] == {
        "configured_mode": "legacy",
        "active_pipeline": "legacy",
        "run_id": None,
    }
    assert payload["paid_api_used"] is False
    assert len(payload["citations"]) == 1
    assert "国际足联" in payload["citations"][0]["text"]
    assert payload["answer"].startswith("逐字稿显示：")
    assert "世界杯商业权益安排" in payload["answer"]


def test_episode_ask_matches_transcript_with_asr_cjk_spacing(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    corrected_path = tmp_path / "data" / "transcripts" / "1.corrected.md"
    corrected_path.write_text(
        "# 测试节目\n\n### 大食代退场\n\n大 食 代 因 为 商 场 运 营 变 化 而 退 场。\n",
        encoding="utf-8",
    )

    response = client.post(
        "/api/ask",
        json={"question": "大食代为什么退场？", "episode_id": 1},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["citations"]
    assert payload["citations"][0]["episode_id"] == 1


def test_episode_overview_uses_sparse_current_episode_context(tmp_path: Path) -> None:
    client = seeded_client(tmp_path, ask_retrieval_mode="v2")

    response = client.post(
        "/api/ask",
        json={"question": "这一期节目讲什么？", "episode_id": 1},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["retrieval"]["fallback"] == "episode_context"
    assert payload["citations"]
    assert {item["episode_id"] for item in payload["citations"]} == {1}


def test_episode_unrelated_question_does_not_escape_episode_scope(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/ask",
        json={"question": "今天天气怎么样？", "episode_id": 1},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["citations"] == []
    assert "没有找到足够相关的原文" in payload["answer"]


def test_price_question_prioritizes_direct_amount(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    (tmp_path / "data" / "transcripts" / "1.corrected.md").write_text(
        "# 测试节目\n\n### 苹果推出设备租赁计划\n\n"
        "苹果推出设备租赁计划。iPhone 的月费从 17.99 美元起，租期最长两年。\n",
        encoding="utf-8",
    )

    response = client.post("/api/ask", json={"question": "苹果租赁计划的价格是多少？"})

    assert response.status_code == 200
    payload = response.json()
    assert payload["citations"][0]["episode_id"] == 1
    assert "17.99 美元" in payload["answer"]


def test_follow_up_question_uses_recent_user_context_for_retrieval(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    response = client.post(
        "/api/ask",
        json={
            "question": "为什么？",
            "context": [
                {"role": "user", "content": "国际足联为什么出售世界杯权益？"},
                {"role": "assistant", "content": "逐字稿提到了世界杯商业权益安排。"},
            ],
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["question"] == "为什么？"
    assert payload["citations"][0]["episode_id"] == 1
    assert "国际足联" in payload["citations"][0]["text"]


def test_ask_v2_uses_corrected_chunks_and_persists_retrieval_run(tmp_path: Path) -> None:
    client = seeded_client(tmp_path, ask_retrieval_mode="v2")

    response = client.post(
        "/api/ask",
        json={"question": "国际足联为什么出售世界杯权益？", "limit": 5},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["retrieval"]["configured_mode"] == "v2"
    assert payload["retrieval"]["active_pipeline"] == "v2"
    assert payload["retrieval"]["run_id"]
    assert payload["citations"]
    assert all(item["source_layer"] == "corrected" for item in payload["citations"])
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        run = connection.execute(
            "SELECT status, mode FROM retrieval_runs WHERE id=?",
            (payload["retrieval"]["run_id"],),
        ).fetchone()
        selected = connection.execute(
            "SELECT COUNT(*) FROM retrieval_candidates WHERE run_id=? AND selected=1",
            (payload["retrieval"]["run_id"],),
        ).fetchone()[0]
    assert run == ("SUCCEEDED", "LIBRARY")
    assert selected == len(payload["citations"])


def test_ask_shadow_mode_audits_v2_without_changing_active_pipeline(tmp_path: Path) -> None:
    client = seeded_client(tmp_path, ask_retrieval_mode="shadow")

    response = client.post(
        "/api/ask",
        json={"question": "国际足联为什么出售世界杯权益？"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["retrieval"]["configured_mode"] == "shadow"
    assert payload["retrieval"]["active_pipeline"] == "legacy"
    assert payload["retrieval"]["run_id"]
    assert payload["retrieval"]["shadow_source_count"] >= 1
    assert payload["citations"]


def test_episode_answer_v2_is_scoped_to_the_requested_episode(tmp_path: Path) -> None:
    client = seeded_client(tmp_path, ask_retrieval_mode="v2")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (2, 1, 'episode-key-2', '干扰节目',
                      '2026-08-08T00:00:00+00:00', '',
                      'https://example.com/two.mp3', 'rss-hash-2',
                      '2026-08-08T00:00:00+00:00', '2026-08-08T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT id, 2, 'test', 'on_demand', 'CATALOGED',
                   '2026-08-08T00:00:00+00:00', '2026-08-08T00:00:00+00:00'
            FROM search_corpora WHERE slug='library'
            """
        )
        connection.execute(
            """
            INSERT INTO segments(episode_id, start_seconds, end_seconds, text, confidence)
            VALUES (2, 5, 15, '国际足联世界杯商业权益的无关干扰内容。', 0.99)
            """
        )

    response = client.post(
        "/api/ask",
        json={
            "question": "国际足联为什么出售世界杯权益？",
            "episode_id": 1,
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["retrieval"]["active_pipeline"] == "v2"
    assert payload["citations"]
    assert {item["episode_id"] for item in payload["citations"]} == {1}
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        mode = connection.execute(
            "SELECT mode FROM retrieval_runs WHERE id=?",
            (payload["retrieval"]["run_id"],),
        ).fetchone()[0]
    assert mode == "EPISODE"


def test_invalid_ask_retrieval_mode_fails_fast(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="legacy, shadow, v2"):
        create_app(
            database_path=tmp_path / "library.sqlite3",
            data_root=tmp_path / "data",
            secret_store=MemorySecretStore(),
            ask_retrieval_mode="unknown",
        )


def test_entity_anchor_prevents_generic_price_results_from_winning(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    transcript_dir = tmp_path / "data" / "transcripts"
    (transcript_dir / "1.corrected.md").write_text(
        "# 和牛节目\n\n### 和牛价格形成\n\n和牛的饲养周期更长，分级标准严格，因此价格更高。\n",
        encoding="utf-8",
    )
    distractor = transcript_dir / "2.corrected.md"
    distractor.write_text(
        "# 汽车节目\n\n### 进口汽车价格\n\n进口汽车因为劳动力成本较高，价格也比较高。\n",
        encoding="utf-8",
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (2, 1, 'episode-key-2', '汽车节目',
                      '2026-08-08T00:00:00+00:00', '', 180,
                      'https://example.com/car.mp3', 'rss-hash-2',
                      '2026-08-08T00:00:00+00:00', '2026-08-08T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (2, 'transcript_corrected', ?, 'succeeded',
                    '2026-08-08T00:00:00+00:00')
            """,
            (str(distractor),),
        )

    response = client.post("/api/ask", json={"question": "和牛为什么价格高？"})

    assert response.status_code == 200
    assert response.json()["citations"][0]["episode_id"] == 1
    assert "和牛" in response.json()["answer"]


def test_long_entity_anchor_does_not_degrade_to_generic_two_character_match(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    (tmp_path / "data" / "transcripts" / "1.corrected.md").write_text(
        "# 玩具节目\n\n### 国际动漫展\n\n风火轮参加了圣地亚哥国际动漫展。\n",
        encoding="utf-8",
    )

    response = client.post(
        "/api/ask",
        json={"question": "国际篮联为什么出售转播权益？"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["citations"] == []
    assert "没有找到足够相关的原文" in payload["answer"]


def test_conversational_prefix_does_not_become_entity_anchor(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    transcript_dir = tmp_path / "data" / "transcripts"
    (transcript_dir / "1.corrected.md").write_text(
        "# 人工智能学习节目\n\n### 学习方法\n\n"
        "高效地学习人工智能需要建立基础、动手实践并持续复盘。\n",
        encoding="utf-8",
    )
    distractor = transcript_dir / "2.corrected.md"
    distractor.write_text(
        "# 生活节目\n\n### 才能与机会\n\n每个人都有自己的才能，也需要等待机会。\n",
        encoding="utf-8",
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (2, 1, 'episode-key-2', '生活节目',
                      '2026-08-08T00:00:00+00:00', '', 180,
                      'https://example.com/life.mp3', 'rss-hash-2',
                      '2026-08-08T00:00:00+00:00', '2026-08-08T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (2, 'transcript_corrected', ?, 'succeeded',
                    '2026-08-08T00:00:00+00:00')
            """,
            (str(distractor),),
        )

    response = client.post(
        "/api/ask", json={"question": "我怎样才能更高效地学习人工智能？"}
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["citations"][0]["episode_id"] == 1
    assert "高效地学习人工智能" in payload["answer"]


def _guide_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, outputs: list[str]):
    """A configured model whose responses are taken in order; Apple's directory is offline."""
    requests: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": f"resp-{len(requests)}",
                "output_text": outputs[len(requests) - 1],
                "usage": {"input_tokens": 30, "output_tokens": 9},
            },
        )

    def offline(*args: object, **kwargs: object) -> None:
        raise httpx.ConnectError("offline")

    monkeypatch.setattr(httpx, "get", offline)
    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("test-key"),
        ai_transport=httpx.MockTransport(handler),
        ask_retrieval_mode="v2",
    )
    configured = client.put(
        "/api/ai/settings",
        json={
            "provider_name": "兼容服务",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "reasoning-model",
            "reasoning_effort": "medium",
            "enabled": True,
        },
    )
    assert configured.status_code == 200
    return client, requests


def test_ask_with_a_model_answers_as_a_podcast_guide_and_audits_the_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, requests = _guide_client(
        tmp_path,
        monkeypatch,
        ['{"in_scope": true, "queries": ["测试"]}', "可以先听这一期。[1]"],
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            "UPDATE podcasts SET image_url=? WHERE id=1",
            ("https://example.com/test-cover.jpg",),
        )

    response = client.post("/api/ask", json={"question": "有没有讲测试方法的节目？"})

    assert response.status_code == 200
    payload = response.json()
    assert payload["mode"] == "ai-podcast-guide"
    assert payload["answer"] == "可以先听这一期。[1]"
    assert payload["ai"]["model"] == "reasoning-model"
    assert payload["retrieval"]["queries"] == ["测试"]
    assert payload["retrieval"]["fallback"] == "directory: AppleDirectoryError"
    (episode,) = payload["citations"]
    assert (episode["kind"], episode["episode_id"], episode["episode_title"]) == (
        "episode", 1, "测试节目"
    )  # fmt: skip
    assert episode["podcast_image_url"] == "https://example.com/test-cover.jpg"
    assert "[1] 测试播客 / 测试节目" in json.dumps(requests[1], ensure_ascii=False)
    assert requests[0]["store"] is False and requests[0]["reasoning"] == {"effort": "medium"}

    runs = client.get("/api/ai/runs").json()
    assert [run["task"] for run in runs[:2]] == ["ask", "ask.plan"], "only the answer is history"
    detail = client.get(f"/api/ai/runs/{runs[0]['id']}").json()
    assert detail["question"] == "有没有讲测试方法的节目？"
    assert detail["output"] == "可以先听这一期。[1]"
    assert detail["citations"] == payload["citations"], "replays with the same numbering"
    assert detail["prompt_version"] == "library-guide-answer-v1"
    assert detail["usage"] == {"input_tokens": 30, "output_tokens": 9}
    assert "input_sha256" not in detail and "base_url" not in detail

    missing = client.get("/api/ai/runs/not-a-real-run")
    assert missing.status_code == 404


def test_a_question_unrelated_to_podcasts_is_declined_and_not_charged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client, requests = _guide_client(
        tmp_path, monkeypatch, ['{"in_scope": false, "queries": []}']
    )
    before = client.get("/api/user/credits").json()["credits"]["balance"]

    response = client.post("/api/ask", json={"question": "帮我写一首关于秋天的诗"})

    assert response.status_code == 200
    assert response.json()["mode"] == "out-of-scope" and response.json()["citations"] == []
    assert len(requests) == 1, "no search and no answer call"
    assert client.get("/api/user/credits").json()["credits"]["balance"] == before
