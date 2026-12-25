from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.db import Database
from podcast_news_lab.search.benchmark import (
    RetrievalBenchmarkSuite,
    run_retrieval_benchmark,
)
from podcast_news_lab.web_api import create_app


def _search_client(tmp_path: Path) -> tuple[TestClient, Path]:
    database_path = tmp_path / "library.sqlite3"
    app = create_app(
        database_path=database_path,
        data_root=tmp_path / "data",
        secret_store=MemorySecretStore(),
    )
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, feed_url, resolved_at
            ) VALUES (1, '测试播客', 'https://example.com/feed.xml',
                      '2026-08-14T00:00:00+00:00')
            """
        )
        connection.executemany(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, description,
                enclosure_url, rss_item_hash, created_at, updated_at
            ) VALUES (?, 1, ?, ?, '2026-08-14T00:00:00+00:00', '',
                      ?, ?, '2026-08-14T00:00:00+00:00',
                      '2026-08-14T00:00:00+00:00')
            """,
            [
                (
                    1,
                    "episode-one",
                    "世界杯商业权益",
                    "https://example.com/one.mp3",
                    "hash-one",
                ),
                (
                    2,
                    "episode-two",
                    "足球赛事运营",
                    "https://example.com/two.mp3",
                    "hash-two",
                ),
            ],
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT corpus.id, episode.id, 'test', 'on_demand', 'CATALOGED',
                   episode.created_at, episode.updated_at
            FROM search_corpora corpus
            CROSS JOIN episodes episode
            WHERE corpus.slug='library'
            """
        )
        connection.executemany(
            """
            INSERT INTO segments(
                episode_id, start_seconds, end_seconds, text, confidence
            ) VALUES (?, ?, ?, ?, 0.99)
            """,
            [
                (1, 12.5, 20.0, "国际足联计划重新讨论世界杯商业权益安排。"),
                (1, 25.0, 32.0, "新的转播协议将影响多个地区。"),
                (2, 8.0, 16.0, "赛事运营还需要考虑场馆和赛程。"),
            ],
        )
    return TestClient(app), database_path


def test_search_api_returns_original_and_selected_sources_with_audit(tmp_path: Path) -> None:
    client, database_path = _search_client(tmp_path)

    response = client.post(
        "/api/search/retrieve",
        json={
            "question": "国际足联如何安排世界杯商业权益？",
            "corpus_slug": "library",
            "limit": 2,
            "candidate_limit": 10,
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["mode"] == "LIBRARY"
    assert payload["retrieval"] == {
        "method": "FTS_RRF",
        "semantic_ran": False,
        "reranker_ran": False,
    }
    assert payload["original_sources"]
    assert payload["sources"]
    assert payload["sources"][0]["episode_id"] == 1
    assert "国际足联" in payload["sources"][0]["text"]
    assert payload["sources"][0]["scores"]["semantic"] is None

    with sqlite3.connect(database_path) as connection:
        run = connection.execute(
            "SELECT status, retrieval_mode FROM retrieval_runs WHERE id=?",
            (payload["run_id"],),
        ).fetchone()
        candidate_counts = connection.execute(
            """
            SELECT COUNT(*), SUM(selected)
            FROM retrieval_candidates WHERE run_id=?
            """,
            (payload["run_id"],),
        ).fetchone()
    assert run == ("SUCCEEDED", "FTS_RRF")
    assert candidate_counts[0] == len(payload["original_sources"])
    assert candidate_counts[1] == len(payload["sources"])


def test_search_corpora_reports_cataloged_and_searchable_counts(tmp_path: Path) -> None:
    client, _ = _search_client(tmp_path)

    response = client.get("/api/search/corpora")

    assert response.status_code == 200
    library = next(item for item in response.json() if item["slug"] == "library")
    public = next(item for item in response.json() if item["slug"] == "public")
    assert library["episode_count"] == 2
    assert library["searchable_episode_count"] == 2
    assert library["chunk_count"] == 3
    assert public["episode_count"] == 0
    assert public["searchable_episode_count"] == 0


def test_retrieval_benchmark_scores_recall_precision_and_zero_evidence(tmp_path: Path) -> None:
    _, database_path = _search_client(tmp_path)
    suite = RetrievalBenchmarkSuite.model_validate(
        {
            "schema_version": "retrieval-benchmark-suite-v1",
            "name": "search-regression",
            "cases": [
                {
                    "case_id": "world-cup-rights",
                    "question": "国际足联如何安排世界杯商业权益？",
                    "expected_episode_ids": [1],
                    "forbidden_episode_ids": [2],
                    "required_source_terms": ["国际足联", "商业权益"],
                },
                {
                    "case_id": "no-evidence",
                    "question": "火星上的播客数据库说了什么？",
                    "expect_no_sources": True,
                },
            ],
        }
    )

    report = run_retrieval_benchmark(Database(database_path), suite)

    assert report["passed"] is True
    assert report["metrics"]["candidate_recall"] == 1.0
    assert report["metrics"]["source_precision"] == 1.0
    assert report["metrics"]["source_expected_recall"] == 1.0
    assert report["metrics"]["required_term_coverage"] == 1.0
    assert report["metrics"]["zero_evidence_pass_rate"] == 1.0
