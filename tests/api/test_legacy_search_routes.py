from __future__ import annotations

from pathlib import Path

from tests.api.support import seeded_client


def test_episodes_match_their_own_title_and_show_notes_never_the_transcript(
    tmp_path: Path,
) -> None:
    client = seeded_client(tmp_path)

    # "世界杯" is spoken in episode 1 but appears in neither its title nor its show notes.
    by_transcript = client.get("/api/search", params={"query": "世界杯"})
    assert by_transcript.status_code == 200
    assert by_transcript.json() == {
        "query": "世界杯",
        "episodes": [],
        "podcasts": [],
        "transcripts": [],
        "counts": {"episodes": 0, "podcasts": 0, "transcripts": 0},
    }

    by_title = client.get("/api/search", params={"query": "测试"})
    assert by_title.status_code == 200
    library_payload = by_title.json()
    assert library_payload["episodes"][0]["title"] == "测试节目"
    assert library_payload["episodes"][0]["match_excerpt"] is None
    assert library_payload["podcasts"][0]["title"] == "测试播客"
    assert library_payload["episodes"][0]["transcript_status"] == "succeeded"
    assert library_payload["counts"] == {"episodes": 1, "podcasts": 1, "transcripts": 0}

    by_notes = client.get("/api/search", params={"query": "说明"}).json()
    assert [episode["id"] for episode in by_notes["episodes"]] == [1]

    single = client.get("/api/search", params={"query": "测"})
    assert single.status_code == 200
    assert single.json()["episodes"][0]["title"] == "测试节目"
    assert client.get("/api/search", params={"query": ""}).status_code == 422


def test_an_episode_is_not_a_hit_for_its_show_name_and_titles_rank_above_notes(
    tmp_path: Path,
) -> None:
    from podcast_news_lab.db import Database

    client = seeded_client(tmp_path)
    long_notes = "开场。" * 120 + "这一期聊到了奥运转播。" + "结尾。" * 120
    with Database(tmp_path / "library.sqlite3").transaction() as conn:
        conn.executemany(
            "INSERT INTO episodes (id, podcast_id, episode_key, title, published_at, "
            "description, enclosure_url, rss_item_hash, created_at, updated_at) "
            "VALUES (?, 1, ?, ?, ?, ?, 'https://example.com/a.mp3', ?, '2026-10-27', "
            "'2026-10-27')",
            [
                (2, "ep-2", "奥运转播权", "2026-09-01", "无关", "h2"),
                (3, "ep-3", "一期长节目", "2026-10-01", long_notes, "h3"),
            ],
        )

    payload = client.get("/api/search", params={"query": "奥运"}).json()
    # The newer episode only mentions it in its notes, so the title match leads.
    assert [episode["id"] for episode in payload["episodes"]] == [2, 3]
    window = payload["episodes"][1]["description"]
    assert "奥运转播" in window and len(window) <= 322 and window.startswith("…")

    # "测试播客" is the show's name; no episode title or notes mention it.
    by_show = client.get("/api/search", params={"query": "测试播客"}).json()
    assert by_show["podcasts"][0]["title"] == "测试播客" and by_show["episodes"] == []


def test_a_show_reached_by_rss_and_by_its_xiaoyuzhou_page_is_one_result(tmp_path: Path) -> None:
    from datetime import UTC, datetime

    from podcast_news_lab.db import Database
    from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
    from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore

    client = seeded_client(tmp_path)
    store = SQLitePublicCorpusStore(Database(tmp_path / "library.sqlite3"))
    now = datetime(2026, 10, 26, tzinfo=UTC)

    def feed(feed_url: str, key: str, title: str) -> FeedResult:
        return FeedResult(
            podcast=PodcastRecord(title="资讯早7点", author="王子Wz", feed_url=feed_url,
                                  resolved_at=now),
            episodes=[EpisodeRecord(guid=key, episode_key=key, title=title, published_at=now,
                                    enclosure_url=f"https://media.example/{key}.m4a",
                                    rss_item_hash=key)],
            requested_count=1,
            available_count=1,
        )  # fmt: skip

    rss = store.sync_catalog(
        feed("https://feed.xyzfm.space/wb39te6k9gqw", "rss-1013", "1013 今日资讯"),
        discovery_source="podcast-detail-refresh",
        processing_policy="metadata_only",
    )
    page = store.sync_catalog(
        feed("https://www.xiaoyuzhoufm.com/podcast/" + "6" * 24, "xiaoyuzhou:" + "1" * 24,
             "1013  今日资讯"),
        discovery_source="xyzrank-hot-episode",
        processing_policy="metadata_only",
    )  # fmt: skip
    assert rss.podcast_id != page.podcast_id

    payload = client.get("/api/search", params={"query": "资讯早7点"}).json()
    assert [podcast["id"] for podcast in payload["podcasts"]] == [rss.podcast_id]
    assert payload["counts"]["podcasts"] == 1

    episodes = client.get("/api/search", params={"query": "今日资讯"}).json()
    assert [episode["id"] for episode in episodes["episodes"]] == list(rss.episode_ids)
    assert episodes["counts"]["episodes"] == 1


def test_the_enlarged_result_shows_the_full_notes_with_their_paragraphs(tmp_path: Path) -> None:
    from podcast_news_lab.db import Database

    client = seeded_client(tmp_path)
    with Database(tmp_path / "library.sqlite3").transaction() as conn:
        conn.execute(
            "INSERT INTO episode_shownotes_sources (episode_id, source_type, source_url, "
            "shownotes_html, shownotes_sha256, fetched_at) VALUES (1, 'xiaoyuzhou', "
            "'https://www.xiaoyuzhoufm.com/episode/1', ?, ?, '2026-10-28')",
            ("<p>本期聊<b>世界杯</b>商业权益。</p><ul><li>嘉宾：A</li><li>主播：B</li></ul>"
             "<p>收听愉快&amp;再见</p>", "0" * 64),
        )  # fmt: skip

    episode = client.get("/api/search/preview/episode/1")
    assert episode.status_code == 200
    assert episode.json() == {
        "kind": "episode",
        "id": 1,
        "title": "测试节目",
        "subtitle": "测试播客",
        "image_url": None,
        "description": "本期聊世界杯商业权益。\n嘉宾：A\n主播：B\n收听愉快&再见",
    }
    podcast = client.get("/api/search/preview/podcast/1").json()
    assert (podcast["title"], podcast["subtitle"], podcast["description"]) == (
        "测试播客", None, "说明"
    )  # fmt: skip
    assert client.get("/api/search/preview/episode/999").status_code == 404
    assert client.get("/api/search/preview/clip/1").status_code == 422
