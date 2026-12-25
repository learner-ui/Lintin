"""Received invalid text may split once; network errors keep their original semantics."""

import json
import sqlite3
from pathlib import Path

import httpx
import pytest

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.episodes.cleanup_service import CleanupTextOutputError
from tests.api.support import seeded_client


@pytest.mark.parametrize("bad_text", [None, "", " " * 3, "x" * 12001, "invalid_structure"])
def test_cleanup_splits_bad_text_and_publishes_all_source_rows(tmp_path: Path, bad_text):
    calls = []

    def handler(request):
        prompt = json.loads(request.content)["input"]
        source = json.loads(
            prompt.split("<transcript_segments>\n")[1].split("\n</transcript_segments>")[0]
        )
        calls.append([row["segment_id"] for row in source])
        output = {
            "segments": [
                {
                    "segment_id": row["segment_id"],
                    "corrected_text": bad_text if len(source) > 1 else row["candidate_text"],
                    "decision": "unchanged",
                    "changes": [],
                }
                for row in source
            ]
        }
        if bad_text == "invalid_structure" and len(source) > 1:
            output = {"segments": "invalid container"}
        return httpx.Response(200, json={"output_text": json.dumps(output)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("fixture"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Fixture",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        db.execute(
            "INSERT INTO segments(episode_id,start_seconds,end_seconds,text,confidence) "
            "VALUES(1,21,30,'第二个测试片段。',0.99)"
        )
        original = db.execute("SELECT id,start_seconds,end_seconds,text FROM segments").fetchall()
    response = client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert response.status_code == 200
    assert len(calls) == 3
    assert calls[1] + calls[2] == calls[0]
    assert len(response.json()["run_ids"]) == 2
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        assert (
            db.execute("SELECT id,start_seconds,end_seconds,text FROM segments").fetchall()
            == original
        )
        assert db.execute("SELECT status FROM ai_runs ORDER BY rowid").fetchall() == [
            ("FAILED",),
            ("SUCCEEDED",),
            ("SUCCEEDED",),
        ]


def test_bad_single_row_stops_without_recursive_retries(tmp_path: Path):
    calls = []

    def handler(request):
        calls.append(request)
        prompt = json.loads(request.content)["input"]
        source = json.loads(
            prompt.split("<transcript_segments>\n")[1].split("\n</transcript_segments>")[0]
        )
        return httpx.Response(
            200,
            json={
                "output_text": json.dumps(
                    {
                        "segments": [
                            {
                                "segment_id": row["segment_id"],
                                "corrected_text": None,
                                "decision": "unchanged",
                                "changes": [],
                            }
                            for row in source
                        ]
                    }
                )
            },
        )

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("fixture"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Fixture",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    with pytest.raises(CleanupTextOutputError):
        client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert len(calls) == 1


def test_long_cleanup_is_packetized_before_any_invalid_response_and_reuses_cache(tmp_path: Path):
    calls = []

    def handler(request):
        prompt = json.loads(request.content)["input"]
        rows = json.loads(
            prompt.split("<transcript_segments>\n")[1].split("\n</transcript_segments>")[0]
        )
        calls.append(rows)
        assert len(rows) <= 64
        assert (
            sum(len(json.dumps(row, ensure_ascii=False, separators=(",", ":"))) for row in rows)
            <= 12000
        )
        output = {
            "segments": [
                {
                    "segment_id": row["segment_id"],
                    "corrected_text": row["candidate_text"],
                    "decision": "unchanged",
                    "changes": [],
                }
                for row in rows
            ]
        }
        return httpx.Response(200, json={"output_text": json.dumps(output)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("fixture"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Fixture",
            "base_url": "https://provider.example/v1",
            "api_mode": "responses",
            "model": "cleanup-model",
            "reasoning_effort": "default",
            "enabled": True,
        },
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        db.executemany(
            "INSERT INTO segments(episode_id,start_seconds,end_seconds,text,confidence) "
            "VALUES(1,?,?,?,0.99)",
            [
                (30 + i * 6, 35 + i * 6, "原始录音保留每句话和时间，不把原文摘要化。" * 4)
                for i in range(130)
            ],
        )
        original = db.execute("SELECT id,start_seconds,end_seconds,text FROM segments").fetchall()
    result = client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert result.status_code == 200, result.text
    assert len(calls) > 2
    assert len({row["segment_id"] for rows in calls for row in rows}) == 131
    count = len(calls)
    repeated = client.post("/api/episodes/1/ai", json={"task": "cleanup"})
    assert repeated.status_code == 200, repeated.text
    assert len(calls) == count
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        assert (
            db.execute("SELECT id,start_seconds,end_seconds,text FROM segments").fetchall()
            == original
        )


def test_long_cleanup_packets_overlap_stream_and_skip_thinking(tmp_path: Path):
    import threading
    import time

    lock = threading.Lock()
    active = {"now": 0, "most": 0}
    payloads = []

    def handler(request):
        payload = json.loads(request.content)
        with lock:
            payloads.append(payload)
            active["now"] += 1
            active["most"] = max(active["most"], active["now"])
        time.sleep(0.2)
        rows = json.loads(
            payload["input"].split("<transcript_segments>\n")[1].split("\n</transcript_segments>")[0]
        )
        with lock:
            active["now"] -= 1
        output = {
            "segments": [
                {"segment_id": row["segment_id"], "corrected_text": row["candidate_text"],
                 "decision": "unchanged", "changes": []}
                for row in rows
            ]
        }
        return httpx.Response(200, json={"output_text": json.dumps(output)})

    client = seeded_client(
        tmp_path,
        secret_store=MemorySecretStore("fixture"),
        ai_transport=httpx.MockTransport(handler),
    )
    client.put(
        "/api/ai/settings",
        json={
            "provider_name": "Fixture", "base_url": "https://provider.example/v1",
            "api_mode": "responses", "model": "cleanup-model", "reasoning_effort": "default",
            "enabled": True,
        },
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        db.executemany(
            "INSERT INTO segments(episode_id,start_seconds,end_seconds,text,confidence) "
            "VALUES(1,?,?,?,0.99)",
            [
                (30 + i * 6, 35 + i * 6, "原始录音保留每句话和时间，不把原文摘要化。" * 4)
                for i in range(130)
            ],
        )
    assert client.post("/api/episodes/1/ai", json={"task": "cleanup"}).status_code == 200
    assert len(payloads) > 2
    assert active["most"] >= 2, "packets of one batch now overlap instead of queueing"
    assert all(item["stream"] is True and item["enable_thinking"] is False for item in payloads)
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        efforts = {row[0] for row in db.execute(
            "SELECT reasoning_effort FROM ai_runs WHERE task='transcript.cleanup'"
        )}
    assert efforts == {"none"}, "the audit records the effort actually used"


def test_cleanup_workers_keep_order_and_the_requesting_user():
    from podcast_news_lab.accounts.actor import Actor, acting_as, current_user_id
    from podcast_news_lab.episodes.cleanup_service import _run_in_order

    with acting_as(Actor(user_id=7, hosted=True)):
        results = _run_in_order(
            lambda index, item: {"index": index, "item": item, "user": current_user_id()},
            [(1, "a"), (2, "b"), (3, "c")],
            2,
        )
    assert [(r["index"], r["item"], r["user"]) for r in results] == [
        (1, "a", 7), (2, "b", 7), (3, "c", 7)
    ]


def test_cleanup_overlap_defaults_to_three_and_is_bounded(monkeypatch):
    from podcast_news_lab.episodes.cleanup_service import _cleanup_workers

    monkeypatch.delenv("PNLAB_TRANSCRIPT_CLEANUP_WORKERS", raising=False)
    assert _cleanup_workers() == 3
    for raw, expected in (("1", 1), ("9", 4), ("0", 1), ("x", 3)):
        monkeypatch.setenv("PNLAB_TRANSCRIPT_CLEANUP_WORKERS", raw)
        assert _cleanup_workers() == expected, raw
