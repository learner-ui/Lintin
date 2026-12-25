import sqlite3
from unittest.mock import Mock

from podcast_news_lab.ai_provider import MemorySecretStore
from podcast_news_lab.presentation import transcript_alignment_cache
from podcast_news_lab.search import related_cache
from tests.api.support import seeded_client


def test_legacy_factory_uses_both_computation_caches(tmp_path, monkeypatch):
    transcript_alignment_cache._aligned.cache_clear()
    related_cache._rankings.clear()
    align = Mock(wraps=transcript_alignment_cache.build_timed_transcript_sentences)
    rank = Mock(wraps=related_cache.rank_related_episodes)
    monkeypatch.setattr(transcript_alignment_cache, "build_timed_transcript_sentences", align)
    monkeypatch.setattr(related_cache, "rank_related_episodes", rank)
    client = seeded_client(tmp_path)
    for _ in range(2):
        assert client.get("/api/episodes/1").status_code == 200
    assert align.call_count == 1
    assert rank.call_count == 1


def test_detail_reuses_presence_but_settings_mutations_refresh_it(tmp_path):
    secrets = MemorySecretStore()
    secrets.get = Mock(wraps=secrets.get)
    client = seeded_client(tmp_path, secret_store=secrets)
    first = client.get("/api/episodes/1?include_related=false")
    assert first.status_code == 200
    count = secrets.get.call_count
    assert count > 0
    assert client.get("/api/episodes/1?include_related=false").json() == first.json()
    assert secrets.get.call_count == count
    request = dict(
        provider_name="Test",
        base_url="http://127.0.0.1:9999/v1",
        model="test-model",
        api_mode="auto",
        reasoning_effort="default",
        enabled=True,
        api_key="test-secret",
    )
    assert client.put("/api/ai/settings", json=request).status_code == 200
    detail = client.get("/api/episodes/1?include_related=false").json()
    assert detail["ai"]["settings"]["configured"] is True
    settings = detail["ai"]["settings"]
    active = next(p for p in settings["providers"] if p["id"] == settings["active_provider_id"])
    assert active["model"] == "test-model"
    assert active["has_api_key"] is True
    request.update(api_key=None, clear_api_key=True, enabled=False)
    assert client.put("/api/ai/settings", json=request).status_code == 200
    detail = client.get("/api/episodes/1?include_related=false").json()
    assert detail["ai"]["settings"]["configured"] is False
    assert detail["ai"]["settings"]["enabled"] is False
    assert "test-secret" not in str(detail)


def test_detail_alignment_refreshes_after_same_file_and_timing_changes(tmp_path):
    client = seeded_client(tmp_path)
    url = "/api/episodes/1?include_related=false"
    before = client.get(url).json()
    path = tmp_path / "data/transcripts/1.corrected.md"
    path.write_text(path.read_text().replace("世界杯", "亚洲杯"))
    with sqlite3.connect(tmp_path / "library.sqlite3") as db:
        db.execute("UPDATE segments SET start_seconds=14, end_seconds=25 WHERE episode_id=1")
    after = client.get(url).json()
    assert after["sentences"] != before["sentences"]
    assert "亚洲杯" in after["sentences"][0]["text"]
    assert after["sentences"][0]["start_seconds"] == 14
    assert client.get(url).json() == after
