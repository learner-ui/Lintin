from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

import podcast_news_lab.api.composition.episodes as episode_composition
import podcast_news_lab.web_api as web_api
from podcast_news_lab.web_api import build_insights, build_timed_transcript_sentences
from tests.api.support import seeded_client


def test_library_and_episode_endpoints_use_seeded_data(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    health = client.get("/api/health").json()
    assert health["status"] == "ok"
    assert health["database_integrity"] == "not_checked"
    assert client.get("/api/stats").json()["episodes"] == 1
    assert client.get("/api/podcasts").json()[0]["title"] == "测试播客"

    detail = client.get("/api/episodes/1")
    assert detail.status_code == 200
    payload = detail.json()
    assert payload["title"] == "测试节目"
    assert payload["sections"][0]["title"] == "国际足联讨论商业权益"
    assert payload["segments"][0]["start_seconds"] == 12.5
    assert payload["sentences"] == [
        {
            "id": 1,
            "start_seconds": 12.5,
            "end_seconds": 20.0,
            "text": "国际足联计划重新讨论世界杯商业权益安排。",
            "speaker": None,
            "kind": "sentence",
            "source": "transcript_corrected",
            "paragraph_id": "0:0",
        }
    ]
    assert payload["navigation"] == {"previous": None, "next": None}
    assert payload["episode"]["description_html"] == "<p>节目说明</p>"
    assert payload["media"] == {
        "kind": "audio",
        "source_url": "https://example.com/audio.mp3",
        "youtube_video_id": None,
    }
    assert payload["quality"]["has_audio"] is False
    assert payload["quality"]["can_stream"] is True
    assert payload["quality"]["audio_source"] == "remote"


def test_episode_detail_restores_verified_http_shownotes_images_without_source_mutation(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    source = (
        '<p>图片说明</p><img src="http://imagev2.xmcdn.com/storages/source.png?x=1&amp;y=2" '
        'alt="节目原图"><img src="http://unknown.example/removed.png" alt="未知图片">'
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE episodes SET description=? WHERE id=1", (source,))

    payload = client.get("/api/episodes/1", params={"include_related": "false"}).json()

    assert payload["episode"]["description_html"] == (
        '<p>图片说明</p><img src="https://imagev2.xmcdn.com/storages/source.png?x=1&amp;y=2" '
        'alt="节目原图" loading="eager" decoding="async" referrerpolicy="no-referrer">'
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        stored = connection.execute("SELECT description FROM episodes WHERE id=1").fetchone()[0]
    assert stored == source


def test_episode_detail_prefers_audited_rich_shownotes_without_overwriting_feed_source(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    raw_description = "<p>RSS 简版说明</p>"
    rich_shownotes = (
        '<p>公开富文本 <strong><a href="https://example.com/podcast">播客链接</a></strong></p>'
        '<span><br></span><p><img src="https://example.com/source.png" alt="正文图">图注</p>'
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("UPDATE episodes SET description=? WHERE id=1", (raw_description,))
        connection.execute(
            """
            INSERT INTO episode_shownotes_sources(
                episode_id, source_type, source_url, shownotes_html,
                shownotes_sha256, fetched_at
            ) VALUES (1, 'xiaoyuzhou', 'https://www.xiaoyuzhoufm.com/episode/source-1',
                      ?, ?, '2026-09-04T00:00:00+00:00')
            """,
            (rich_shownotes, "0" * 64),
        )

    payload = client.get("/api/episodes/1", params={"include_related": "false"}).json()

    assert payload["episode"]["description"] == "RSS 简版说明"
    assert payload["episode"]["description_html"] == (
        '<p>公开富文本 <strong><a href="https://example.com/podcast" target="_blank" '
        'rel="noreferrer noopener">播客链接</a></strong></p>'
        '\n<p><img src="https://example.com/source.png" alt="正文图" loading="eager" '
        'decoding="async" referrerpolicy="no-referrer">图注</p>'
    )
    assert "<br>" not in payload["episode"]["description_html"]
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        stored = connection.execute("SELECT description FROM episodes WHERE id=1").fetchone()[0]
    assert stored == raw_description


def test_episode_navigation_stays_within_the_podcast_and_uses_feed_direction(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, author, feed_url, resolved_at, raw_lookup_json
            ) VALUES (
                2, '另一个播客', '另一位作者', 'https://example.com/other.xml',
                '2026-08-12T00:00:00+00:00', '{}'
            )
            """
        )
        connection.executemany(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, enclosure_url,
                rss_item_hash, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    2,
                    1,
                    "episode-key-2",
                    "较早一集",
                    "2026-08-10T00:00:00+00:00",
                    "https://example.com/audio-2.mp3",
                    "rss-hash-2",
                    "2026-08-10T00:00:00+00:00",
                    "2026-08-10T00:00:00+00:00",
                ),
                (
                    3,
                    1,
                    "episode-key-3",
                    "同日较早一集",
                    "2026-08-11T00:00:00+00:00",
                    "https://example.com/audio-3.mp3",
                    "rss-hash-3",
                    "2026-08-11T00:00:00+00:00",
                    "2026-08-11T00:00:00+00:00",
                ),
                (
                    4,
                    1,
                    "episode-key-4",
                    "同日最新一集",
                    "2026-08-11T00:00:00+00:00",
                    "https://example.com/audio-4.mp3",
                    "rss-hash-4",
                    "2026-08-11T00:00:00+00:00",
                    "2026-08-11T00:00:00+00:00",
                ),
                (
                    10,
                    2,
                    "episode-key-10",
                    "其他播客更新",
                    "2026-08-12T00:00:00+00:00",
                    "https://example.com/audio-10.mp3",
                    "rss-hash-10",
                    "2026-08-12T00:00:00+00:00",
                    "2026-08-12T00:00:00+00:00",
                ),
            ],
        )

    navigation = {
        episode_id: client.get(
            f"/api/episodes/{episode_id}", params={"include_related": "false"}
        ).json()["navigation"]
        for episode_id in (4, 3, 2, 1, 10)
    }

    assert navigation[4] == {
        "previous": None,
        "next": {"id": 3, "title": "同日较早一集"},
    }
    assert navigation[3] == {
        "previous": {"id": 4, "title": "同日最新一集"},
        "next": {"id": 2, "title": "较早一集"},
    }
    assert navigation[2] == {
        "previous": {"id": 3, "title": "同日较早一集"},
        "next": {"id": 1, "title": "测试节目"},
    }
    assert navigation[1] == {
        "previous": {"id": 2, "title": "较早一集"},
        "next": None,
    }
    assert navigation[10] == {"previous": None, "next": None}


def test_episode_detail_related_episodes_use_local_library_topic_fallback(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO podcasts(
                id, title, author, description, image_url, feed_url, resolved_at, raw_lookup_json
            ) VALUES (2, '汽车观察', '作者', '说明', NULL,
                      'https://example.com/car.xml', '2026-08-09T00:00:00+00:00', '{}')
            """
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, guid, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, enclosure_type, rss_item_hash,
                created_at, updated_at
            ) VALUES (2, 2, NULL, 'episode-key-2', '小米汽车的新产品',
                      '2026-08-10T00:00:00+00:00', '新能源汽车与智能汽车。', 240,
                      'https://example.com/car.mp3', 'audio/mpeg', 'rss-hash-2',
                      '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:00+00:00')
            """
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT id, 2, 'test', 'on_demand', 'CATALOGED',
                   '2026-08-09T00:00:00+00:00', '2026-08-09T00:00:00+00:00'
            FROM search_corpora WHERE slug='library'
            """
        )
        connection.execute(
            """
            UPDATE episodes
            SET title='华为不造车，鸿蒙智行', description='华为参与汽车行业，讨论智能汽车。'
            WHERE id=1
            """
        )

    related = client.get("/api/episodes/1").json()["related"]

    assert [item["id"] for item in related] == [2]


def test_episode_detail_related_episodes_stays_empty_without_library_evidence(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)

    assert client.get("/api/episodes/1").json()["related"] == []


def test_episode_detail_can_defer_related_ranking_without_changing_the_related_contract(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = seeded_client(tmp_path)

    def unexpected_ranking(*_args: Any, **_kwargs: Any) -> tuple[Any, ...]:
        raise AssertionError("deferred episode detail should not rank related episodes")

    monkeypatch.setattr(web_api, "rank_related_episodes", unexpected_ranking)

    response = client.get("/api/episodes/1", params={"include_related": "false"})

    assert response.status_code == 200
    assert response.json()["related"] == []


def test_episode_related_endpoint_uses_the_same_ranked_payload_as_episode_detail(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, guid, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, enclosure_type,
                enclosure_declared_length, episode_url, explicit, rss_item_hash,
                created_at, updated_at
            ) VALUES (
                2, 1, NULL, 'episode-key-2', '国际足联商业权益更新',
                '2026-08-10T00:00:00+00:00', '世界杯商业权益安排', 300,
                'https://example.com/audio-2.mp3', 'audio/mpeg', NULL, NULL, NULL,
                'rss-hash-2', '2026-08-10T00:00:00+00:00',
                '2026-08-10T00:00:00+00:00'
            )
            """
        )
        connection.execute(
            """
            INSERT INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            )
            SELECT id, 2, 'test', 'on_demand', 'CATALOGED',
                   '2026-08-10T00:00:00+00:00', '2026-08-10T00:00:00+00:00'
            FROM search_corpora WHERE slug='library'
            """
        )

    expected = client.get("/api/episodes/1").json()["related"]
    deferred = client.get("/api/episodes/1/related")

    assert deferred.status_code == 200
    assert deferred.json() == expected


def test_episode_apis_expose_normalized_youtube_media_identity(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    source_url = "https://www.youtube.com/watch?v=Fuj-davSvdM"
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            UPDATE episodes
            SET enclosure_url=?, enclosure_type='video/youtube', episode_url=?
            WHERE id=1
            """,
            (source_url, source_url),
        )
        connection.execute(
            """
            INSERT INTO episode_import_metadata(
                episode_id, source_type, source_url, created_at, updated_at
            ) VALUES (1, 'youtube', ?, '2026-08-09T00:00:00+00:00',
                      '2026-08-09T00:00:00+00:00')
            """,
            (source_url,),
        )

    expected = {
        "kind": "youtube",
        "source_url": source_url,
        "youtube_video_id": "Fuj-davSvdM",
    }
    assert client.get("/api/episodes/1").json()["media"] == expected
    assert client.get("/api/episodes").json()[0]["media"] == expected


def test_episode_audio_streams_from_rss_until_local_audio_exists(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    remote = client.get("/api/episodes/1/audio", follow_redirects=False)

    assert remote.status_code == 307
    assert remote.headers["location"] == "https://example.com/audio.mp3"
    assert remote.headers["cache-control"] == "no-store"

    audio_path = tmp_path / "data" / "audio" / "1.mp3"
    audio_path.parent.mkdir(parents=True)
    audio_path.write_bytes(b"local-audio")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'audio', ?, 'succeeded', '2026-08-09T00:00:00+00:00')
            """,
            (str(audio_path),),
        )

    local = client.get("/api/episodes/1/audio", follow_redirects=False)
    detail = client.get("/api/episodes/1").json()

    assert local.status_code == 200
    assert local.content == b"local-audio"
    assert detail["quality"]["has_audio"] is True
    assert detail["quality"]["can_stream"] is True
    assert detail["quality"]["audio_source"] == "local"


def test_build_insights_uses_source_language_for_english_fallback(tmp_path: Path) -> None:
    transcript = tmp_path / "english.corrected.md"
    transcript.write_text(
        "# English episode\n\n### Product updates\n\n"
        "Apple is changing its product strategy. The market is watching closely.\n",
        encoding="utf-8",
    )

    insights = build_insights(
        1,
        "English episode",
        "A long English description that should not be rendered as a Chinese fallback. " * 8,
        transcript,
    )

    assert insights["summary"].startswith("This episode covers")


def test_build_insights_does_not_use_mismatched_chinese_description_for_english_summary(
    tmp_path: Path,
) -> None:
    transcript = tmp_path / "english-metadata-mismatch.corrected.md"
    transcript.write_text(
        "# English episode\n\n### Product updates\n\n"
        "Apple is changing its product strategy. The market is watching closely.\n",
        encoding="utf-8",
    )

    insights = build_insights(
        1,
        "English episode",
        "本集讨论产品策略和市场变化。",
        transcript,
    )

    assert insights["summary"].startswith("This episode covers")


def test_corrected_sentences_share_a_raw_segment_without_losing_faithful_text() -> None:
    sentences = build_timed_transcript_sentences(
        [{"title": "开场", "paragraphs": ["声动早咖啡。今天好。"]}],
        [
            {
                "id": 1,
                "start_seconds": 0.0,
                "end_seconds": 4.0,
                "text": "生动早咖啡今天好",
                "speaker": None,
            }
        ],
    )

    assert [item["text"] for item in sentences] == ["声动早咖啡。", "今天好。"]
    assert sentences[0]["start_seconds"] == 0.0
    assert 2.0 < sentences[0]["end_seconds"] < 3.5
    assert sentences[0]["end_seconds"] == sentences[1]["start_seconds"]
    assert sentences[1]["end_seconds"] == 4.0


def test_speaker_timeline_is_aligned_without_changing_sentence_text() -> None:
    sentences = build_timed_transcript_sentences(
        [{"title": "开场", "paragraphs": ["第一句。第二句。"]}],
        [
            {
                "id": 1,
                "start_seconds": 0.0,
                "end_seconds": 4.0,
                "text": "第一句第二句",
                "speaker": None,
            }
        ],
        speaker_turns=[
            {"speaker": "肖文杰", "start_seconds": 0.0, "end_seconds": 2.0},
            {"speaker": "约小亚", "start_seconds": 2.0, "end_seconds": 4.0},
        ],
    )

    assert [item["text"] for item in sentences] == ["第一句。", "第二句。"]
    assert [item["speaker"] for item in sentences] == ["肖文杰", "约小亚"]


def test_pending_episode_detail_is_actionable_instead_of_404(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute("DELETE FROM artifacts WHERE kind='transcript_corrected'")
    (tmp_path / "data" / "transcripts" / "1.corrected.md").unlink()

    response = client.get("/api/episodes/1")

    assert response.status_code == 200
    payload = response.json()
    assert payload["sections"] == []
    assert payload["quality"]["review_gate"] == "PENDING"
    assert payload["quality"]["has_corrected"] is False
    assert payload["quality"]["workspace_ready"] is False


def test_unreviewed_canonical_detail_skips_corrected_sentence_alignment(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = seeded_client(tmp_path)
    canonical_path = tmp_path / "data" / "transcripts" / "1.canonical.json"
    canonical_path.write_text(
        json.dumps(
            {
                "transcript": {
                    "provider": "local",
                    "model": "fixture",
                    "audio_sha256": "0" * 64,
                    "audio_duration_seconds": 240,
                    "language": "zho",
                    "text": "这是未审校的 canonical 句子。",
                    "segments": [
                        {
                            "start_seconds": 12.5,
                            "end_seconds": 20.0,
                            "text": "这是未审校的 canonical 句子。",
                        }
                    ],
                    "words": [],
                    "capabilities": {
                        "speaker_diarization": False,
                        "word_timestamps": False,
                        "segment_timestamps": True,
                    },
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'transcript_canonical', ?, 'succeeded',
                    '2026-08-09T00:00:00+00:00')
            """,
            (str(canonical_path),),
        )

    def unexpected_alignment(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
        raise AssertionError("corrected sentence alignment should not run")

    monkeypatch.setattr(web_api, "build_timed_transcript_sentences", unexpected_alignment)
    response = client.get("/api/episodes/1")

    assert response.status_code == 200
    assert response.json()["sentences"] == [
        {
            "id": 1,
            "start_seconds": 12.5,
            "end_seconds": 20.0,
            "text": "这是未审校的 canonical 句子。",
            "speaker": None,
            "kind": "sentence",
            "source": "transcript_raw",
        }
    ]


def test_corrected_ai_detail_does_not_load_unused_canonical_projection(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ai_corrected_path = tmp_path / "data" / "transcripts" / "1.ai-corrected.md"

    def unexpected_canonical_load(*_args: Any, **_kwargs: Any) -> list[dict[str, Any]]:
        raise AssertionError("canonical projection is unused for an AI-corrected detail")

    monkeypatch.setattr(
        episode_composition,
        "load_canonical_display_segments",
        unexpected_canonical_load,
    )
    client = seeded_client(tmp_path)
    ai_corrected_path.write_text(
        "# 测试节目\n\n### 国际足联讨论商业权益\n\n国际足联计划重新讨论世界杯商业权益安排。\n",
        encoding="utf-8",
    )
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        connection.execute(
            """
            INSERT INTO artifacts(episode_id, kind, path, status, created_at)
            VALUES (1, 'transcript_corrected_ai', ?, 'succeeded',
                    '2026-08-09T00:00:00+00:00')
            """,
            (str(ai_corrected_path),),
        )

    response = client.get("/api/episodes/1", params={"include_related": "false"})

    assert response.status_code == 200
    assert response.json()["quality"]["has_corrected"] is True


def test_corrected_ai_detail_aligns_clauses_to_canonical_words(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    transcript_dir = tmp_path / "data" / "transcripts"
    corrected_text = "今天讨论 OpenAI 公布的新价格计划，接下来分析消费者怎样选择购买渠道。"
    raw_text = corrected_text.replace("OpenAI", "Open AI")
    words = [
        {
            "text": "今天讨论 Open AI 公布的新价格计划，",
            "start_seconds": 12.5,
            "end_seconds": 14.8,
            "speaker": "A",
        },
        {
            "text": "接下来分析消费者怎样选择购买渠道。",
            "start_seconds": 15.7,
            "end_seconds": 19.2,
            "speaker": "A",
        },
    ]
    canonical_path = transcript_dir / "1.words.canonical.json"
    canonical_path.write_text(
        json.dumps(
            {
                "transcript": {
                    "provider": "local",
                    "model": "fixture",
                    "audio_sha256": "0" * 64,
                    "audio_duration_seconds": 240,
                    "language": "zh",
                    "text": raw_text,
                    "segments": [{"text": raw_text, "start_seconds": 12.5, "end_seconds": 20}],
                    "words": words,
                    "capabilities": {
                        "speaker_diarization": True,
                        "word_timestamps": True,
                        "segment_timestamps": True,
                    },
                }
            },
            ensure_ascii=False,
        )
    )
    corrected_path = transcript_dir / "1.words.ai-corrected.md"
    corrected_path.write_text(f"# 测试节目\n\n## 逐字稿\n\n{corrected_text}\n")
    with sqlite3.connect(tmp_path / "library.sqlite3") as connection:
        for kind, path in [
            ("transcript_canonical", canonical_path),
            ("transcript_corrected_ai", corrected_path),
        ]:
            connection.execute(
                "INSERT INTO artifacts(episode_id, kind, path, status, created_at) "
                "VALUES(1, ?, ?, 'succeeded', '2026-09-14T00:00:00+00:00')",
                (kind, str(path)),
            )
    response = client.get("/api/episodes/1", params={"include_related": "false"})
    assert response.status_code == 200
    sentences = response.json()["sentences"]
    assert "".join(s["text"] for s in sentences) == corrected_text
    assert [s["start_seconds"] for s in sentences] == [12.5, 15.7]
    assert [s["end_seconds"] for s in sentences] == [14.8, 19.2]
    assert all(s["speaker"] == "A" for s in sentences)
    assert "Open AI" in json.loads(canonical_path.read_text())["transcript"]["text"]


def test_vtt_export_is_generated_from_srt(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)

    response = client.get("/api/episodes/1/export/vtt")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/vtt")
    assert response.text.startswith("WEBVTT\n\n")
    assert "00:00:12.500 --> 00:00:20.000" in response.text


def test_export_rebases_stale_artifact_paths_to_current_data_root(tmp_path: Path) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            "UPDATE artifacts SET path=? WHERE episode_id=1 AND kind='transcript_corrected'",
            ("/another/computer/podcast-news-lab/data/transcripts/1.corrected.md",),
        )

    response = client.get("/api/episodes/1/export/markdown")

    assert response.status_code == 200
    assert "国际足联讨论商业权益" in response.text


def test_episode_detail_rebases_stale_corrected_path_before_classifying_state(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)
    database_path = tmp_path / "library.sqlite3"
    with sqlite3.connect(database_path) as connection:
        connection.execute(
            "UPDATE artifacts SET path=? WHERE episode_id=1 AND kind='transcript_corrected'",
            ("/another/computer/podcast-news-lab/data/transcripts/1.corrected.md",),
        )

    response = client.get("/api/episodes/1")

    assert response.status_code == 200
    payload = response.json()
    assert payload["quality"]["has_corrected"] is True
    assert payload["quality"]["review_gate"] == "UNREVIEWED"
    assert payload["sections"][0]["title"] == "国际足联讨论商业权益"
