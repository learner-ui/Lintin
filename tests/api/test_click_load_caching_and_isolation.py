"""Regression tests for click-to-load read caches, invalidation, and multi-user isolation."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from unittest.mock import Mock

from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore
from podcast_news_lab.accounts.actor import Actor, acting_as
from podcast_news_lab.accounts.visibility import grant_private
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database
from podcast_news_lab.discovery.snapshot_store import PodcastRankingEntry
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.presentation import transcript_alignment_cache as alignment_cache
from podcast_news_lab.transcript_text import (
    _build_midpoint_speaker_lookup,
    build_interval_speaker_lookup,
    speaker_for_interval,
)

from .support import seeded_client


class _RecordingMailer:
    def __init__(self) -> None:
        self.codes: dict[str, str] = {}

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        self.codes[email] = code


def _hosted_pair(tmp_path: Path) -> tuple[TestClient, TestClient, TestClient, Database]:
    mailer = _RecordingMailer()
    owner_client = seeded_client(
        tmp_path,
        hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=False),
    )
    database = Database(tmp_path / "library.sqlite3")
    accounts = AccountService(AccountStore(database), secret=b"s" * 32, mailer=None)
    for email in ("owner@example.com", "alice@example.com", "bob@example.com"):
        accounts.invite(email)

    authed: list[TestClient] = []
    for email in ("owner@example.com", "alice@example.com", "bob@example.com"):
        client = TestClient(owner_client.app)
        assert client.post("/api/auth/request-code", json={"email": email}).status_code == 202
        verified = client.post(
            "/api/auth/verify", json={"email": email, "code": mailer.codes[email]}
        )
        assert verified.status_code == 200, verified.text
        authed.append(client)
    return authed[0], authed[1], authed[2], database


def test_midpoint_and_interval_speaker_lookup_preserve_exact_first_match_semantics() -> None:
    # Includes overlapping ranges, a None-speaker range preceding a named range, and gaps.
    raw_ranges = [
        {
            "start": 0,
            "end": 4,
            "segment": {"start_seconds": 0.0, "end_seconds": 10.0, "speaker": "Host"},
        },
        {
            "start": 4,
            "end": 8,
            "segment": {"start_seconds": 2.0, "end_seconds": 4.0, "speaker": "Guest"},
        },
        {
            "start": 8,
            "end": 12,
            "segment": {"start_seconds": 12.0, "end_seconds": 15.0, "speaker": None},
        },
        {
            "start": 12,
            "end": 16,
            "segment": {"start_seconds": 12.5, "end_seconds": 16.0, "speaker": "Guest"},
        },
        {
            "start": 16,
            "end": 20,
            "segment": {"start_seconds": 20.0, "end_seconds": 22.0, "speaker": "Host"},
        },
    ]
    lookup = _build_midpoint_speaker_lookup(raw_ranges)
    for probe in (-1.0, 0.0, 2.5, 9.99, 10.0, 11.0, 13.0, 15.5, 21.0, 25.0):
        expected = next(
            (
                item["segment"].get("speaker")
                for item in raw_ranges
                if float(item["segment"]["start_seconds"])
                <= probe
                < float(item["segment"]["end_seconds"])
            ),
            None,
        )
        assert lookup(probe) == expected

    # Non-monotonic start times also preserve first-match order.
    unsorted_ranges = [raw_ranges[4], raw_ranges[1], raw_ranges[0]]
    unsorted_lookup = _build_midpoint_speaker_lookup(unsorted_ranges)
    for probe in (1.0, 3.0, 21.0, 30.0):
        expected = next(
            (
                item["segment"].get("speaker")
                for item in unsorted_ranges
                if float(item["segment"]["start_seconds"])
                <= probe
                < float(item["segment"]["end_seconds"])
            ),
            None,
        )
        assert unsorted_lookup(probe) == expected

    turns = [
        {"start_seconds": 0.0, "end_seconds": 5.0, "speaker": "A"},
        {"start_seconds": 3.0, "end_seconds": 9.0, "speaker": "B"},
        {"start_seconds": 12.0, "end_seconds": 15.0, "speaker": "C"},
    ]
    interval_lookup = build_interval_speaker_lookup(turns)
    for s, e in ((0.0, 2.0), (2.0, 8.0), (5.5, 11.0), (9.5, 11.5), (12.0, 14.0)):
        assert interval_lookup(s, e) == speaker_for_interval(s, e, turns)


def test_large_word_timestamp_alignment_caches_multi_megabyte_inputs(monkeypatch) -> None:
    alignment_cache._aligned.cache_clear()
    # > 30,000 word dicts serialize to > 2.2 MB JSON (above the old 2 MB limit).
    words = [
        {
            "text": "测试词",
            "start_seconds": round(i * 0.2, 2),
            "end_seconds": round(i * 0.2 + 0.18, 2),
            "speaker": "SPEAKER_00",
        }
        for i in range(32_000)
    ]
    args = dict(
        sections=[{"title": "开场", "paragraphs": ["测试词测试词测试词。"]}],
        segments=[{"text": "测试词测试词测试词。", "start_seconds": 0.0, "end_seconds": 2.0}],
        outline=[],
        speaker_turns=None,
        word_timestamps=words,
    )
    sample_sentence = {
        "id": 1,
        "text": "ok",
        "start_seconds": 0.0,
        "end_seconds": 1.0,
        "speaker": "SPEAKER_00",
        "kind": "sentence",
        "source": "transcript_corrected",
        "paragraph_id": "0:0",
    }
    spy = Mock(side_effect=lambda *a, **kw: [dict(sample_sentence)])
    monkeypatch.setattr(alignment_cache, "build_timed_transcript_sentences", spy)
    first = alignment_cache.cached_timed_transcript_sentences(**args)
    second = alignment_cache.cached_timed_transcript_sentences(**args)
    assert first == second
    assert spy.call_count == 1
    assert alignment_cache._aligned.cache_info().currsize == 1


def test_episode_detail_cache_isolates_users_and_invalidates_on_ai_and_private_access(
    tmp_path: Path,
    monkeypatch,
) -> None:
    from podcast_news_lab.api.composition import episodes as ep_comp
    from podcast_news_lab.episodes import knowledge_projection

    insights_spy = Mock(wraps=knowledge_projection.build_insights)
    monkeypatch.setattr(knowledge_projection, "build_insights", insights_spy)
    monkeypatch.setattr(ep_comp, "build_insights", insights_spy)

    owner, alice, bob, database = _hosted_pair(tmp_path)

    # Owner reads episode 1 -> populates shared content projection cache.
    r_owner = owner.get("/api/episodes/1")
    assert r_owner.status_code == 200
    assert insights_spy.call_count == 1
    assert r_owner.json()["quality"]["workspace_ready"] is False

    # Alice mutates personal state + adds a highlight on episode 1.
    state_resp = alice.put(
        "/api/episodes/1/state",
        json={
            "starred": True,
            "completed": True,
            "play_position_seconds": 88,
            "in_library": True,
        },
    )
    assert state_resp.status_code == 200
    hl_resp = alice.post(
        "/api/highlights",
        json={
            "episode_id": 1,
            "start_seconds": 1.0,
            "end_seconds": 3.0,
            "selected_text": "Alice专属高亮",
        },
    )
    assert hl_resp.status_code == 200

    # Alice and Bob both hit the warm shared content cache (insights_spy stays at 1!)
    # while receiving strictly isolated personal state and highlights.
    alice_detail = alice.get("/api/episodes/1").json()
    bob_detail = bob.get("/api/episodes/1").json()
    assert insights_spy.call_count == 1
    assert alice_detail["state"]["starred"] == 1
    assert alice_detail["state"]["completed"] == 1
    assert alice_detail["state"]["play_position_seconds"] == 88
    assert alice_detail["state"]["in_library"] == 1
    assert len(alice_detail["highlights"]) == 1

    assert bob_detail["state"]["starred"] == 0
    assert bob_detail["state"]["completed"] == 0
    assert bob_detail["state"]["play_position_seconds"] == 0
    assert bob_detail["state"]["in_library"] == 0
    assert bob_detail["highlights"] == []

    # Publishing a succeeded knowledge AI run immediately invalidates the cached content projection.
    with sqlite3.connect(database.path) as conn:
        conn.execute(
            """
            INSERT INTO ai_runs(
                id, task, episode_id, input_sha256, provider_name, base_url, api_mode,
                model, reasoning_effort, prompt_version, status, started_at, output_json
            ) VALUES (
                'run-know-1', 'knowledge', 1, 'sha-1', 'fixture', 'http://localhost',
                'chat_completions', 'fixture', 'none', 'v1', 'SUCCEEDED',
                '2026-11-18T00:00:00Z', '{"summary": "新摘要"}'
            )
            """
        )
    refreshed = owner.get("/api/episodes/1").json()
    assert refreshed["quality"]["workspace_ready"] is True
    assert refreshed["ai"]["knowledge"]["run_id"] == "run-know-1"

    # Private episode owned only by Alice never leaks to Bob even after Alice warms cache.
    with sqlite3.connect(database.path) as conn:
        alice_uid = conn.execute(
            "SELECT id FROM users WHERE email='alice@example.com'"
        ).fetchone()[0]
        conn.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, episode_key, title, published_at, enclosure_url,
                rss_item_hash, created_at, updated_at
            ) VALUES (99, 1, 'priv-99', 'Alice私密单集', '2026-11-18T00:00:00Z',
                      'https://example.com/99.mp3', 'h-99', 'now', 'now')
            """
        )
        grant_private(conn, 99, int(alice_uid), "2026-11-18T00:00:00Z")
    assert alice.get("/api/episodes/99").status_code == 200
    assert bob.get("/api/episodes/99").status_code == 404


def test_discovery_read_cache_hits_invalidates_and_isolates_user_shelves(tmp_path: Path) -> None:
    _ = seeded_client(tmp_path)
    db_path = tmp_path / "library.sqlite3"
    db = Database(db_path)

    with sqlite3.connect(db_path) as conn:
        public_corpus_id = conn.execute(
            "SELECT id FROM search_corpora WHERE slug='public'"
        ).fetchone()[0]
        conn.execute(
            """
            INSERT OR IGNORE INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) VALUES (?, 1, 'apple', 'now', 'now')
            """,
            (public_corpus_id,),
        )
        for ep_id, is_private in ((20, False), (21, True)):
            conn.execute(
                """
                INSERT INTO episodes(
                    id, podcast_id, episode_key, title, published_at, enclosure_url,
                    rss_item_hash, created_at, updated_at
                ) VALUES (?, 1, ?, ?, '2026-11-10T00:00:00+00:00',
                          'https://cdn.example.com/audio.mp3', ?, 'now', 'now')
                """,
                (ep_id, f"k-{ep_id}", f"节目 {ep_id}", f"h-{ep_id}"),
            )
            if not is_private:
                conn.execute(
                    """
                    INSERT INTO corpus_episode_memberships(
                        corpus_id, episode_id, discovery_source, processing_policy,
                        processing_status, added_at, last_seen_at
                    ) VALUES (?, ?, 'apple', 'metadata_only', 'SEARCHABLE', 'now', 'now')
                    """,
                    (public_corpus_id, ep_id),
                )
            else:
                grant_private(conn, ep_id, 2, "2026-11-10T00:00:00+00:00")
            conn.execute(
                """
                INSERT INTO artifacts(episode_id, kind, path, size_bytes, status, created_at)
                VALUES (?, 'audio', '', 1024, 'purged', 'now')
                """,
                (ep_id,),
            )
            conn.execute(
                """
                INSERT INTO segments(episode_id, start_seconds, end_seconds, text)
                VALUES (?, 0.0, 5.0, '正文')
                """,
                (ep_id,),
            )
            conn.execute(
                """
                INSERT INTO transcript_chunks(
                    episode_id, position, start_seconds, end_seconds, text,
                    source_layer, index_version, created_at, updated_at
                ) VALUES (?, 0, 0.0, 5.0, '正文', 'corrected', 'v1', 'now', 'now')
                """,
                (ep_id,),
            )
            conn.execute(
                """
                INSERT INTO ai_runs(
                    id, task, episode_id, input_sha256, provider_name, base_url, api_mode,
                    model, reasoning_effort, prompt_version, status, started_at, finished_at
                ) VALUES (
                    ?, 'knowledge', ?, 'sha', 'fixture', 'http://localhost',
                    'chat_completions', 'fixture', 'none', 'v1', 'SUCCEEDED',
                    '2026-11-11T00:00:00+00:00', '2026-11-11T00:00:00+00:00'
                )
                """,
                (f"know-{ep_id}", ep_id),
            )
        # User 2 completed public episode 20; User 3 has not.
        conn.execute(
            """
            INSERT INTO user_episode_state(user_id, episode_id, completed, updated_at)
            VALUES (2, 20, 1, '2026-11-12T00:00:00+00:00')
            """
        )

    store = SQLiteDiscoveryStore(db)
    store.replace_popular_podcast_snapshot(
        provider="apple_charts",
        storefront="cn",
        source_url="https://example.com/chart",
        fetched_at="2026-11-18T00:00:00+00:00",
        expires_at=None,
        entries=(
            PodcastRankingEntry(
                position=1,
                podcast_id=1,
                external_id="p1",
                categories=("Tech",),
            ),
        ),
    )

    rank_spy = Mock(wraps=store.ranker.rank)
    store.ranker.rank = rank_spy

    with acting_as(Actor(user_id=2, hosted=True)):
        home_u2 = store.home()
    with acting_as(Actor(user_id=3, hosted=True)):
        home_u3 = store.home()

    # Shared public ranking ran only ONCE across User 2 and User 3!
    assert rank_spy.call_count == 1

    # User 2 sees their private processed episode 21 in `latest`; User 3 NEVER sees 21!
    assert [e.id for e in home_u2.latest] == [21, 20]
    assert [e.id for e in home_u3.latest] == [20]

    # User 2 completed episode 20 so `for_you` excludes 20 for User 2, while User 3 still gets 20!
    assert 20 not in [e.id for e in home_u2.for_you]
    assert 20 in [e.id for e in home_u3.for_you]

    # Publishing a new collection immediately invalidates the discovery cache.
    store.replace_editorial_collection(
        collection_id="featured-tech",
        name="精选科技",
        episode_ids=(20,),
    )
    home_after_col = store.home()
    assert [c.id for c in home_after_col.collections] == ["featured-tech"]


def test_public_view_home_and_episode_json_caches_invalidate_on_sample_revocation(
    tmp_path: Path,
) -> None:
    owner, _alice, _bob, database = _hosted_pair(tmp_path)
    guest_client = TestClient(owner.app)

    with database.transaction() as conn:
        public_corpus_id = conn.execute(
            "SELECT id FROM search_corpora WHERE slug='public'"
        ).fetchone()[0]
        conn.execute(
            """
            INSERT OR IGNORE INTO corpus_podcast_memberships(
                corpus_id, podcast_id, discovery_source, added_at, last_seen_at
            ) VALUES (?, 1, 'apple', 'now', 'now')
            """,
            (public_corpus_id,),
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO corpus_episode_memberships(
                corpus_id, episode_id, discovery_source, processing_policy,
                processing_status, added_at, last_seen_at
            ) VALUES (?, 1, 'apple', 'metadata_only', 'SEARCHABLE', 'now', 'now')
            """,
            (public_corpus_id,),
        )
        conn.execute(
            """
            INSERT INTO public_episode_samples(episode_id, published_by, published_at)
            VALUES (1, 1, '2026-11-18T00:00:00Z')
            """
        )

    first_home = guest_client.get("/api/public/home")
    second_home = guest_client.get("/api/public/home")
    assert first_home.status_code == 200 and second_home.status_code == 200
    assert [s["id"] for s in first_home.json()["samples"]] == [1]
    assert first_home.content == second_home.content

    first_ep = guest_client.get("/api/public/episodes/1")
    second_ep = guest_client.get("/api/public/episodes/1")
    assert first_ep.status_code == 200 and second_ep.status_code == 200
    assert first_ep.content == second_ep.content

    # Revoking the sample immediately invalidates both /api/public/home and /api/public/episodes/1!
    with sqlite3.connect(database.path) as conn:
        conn.execute(
            "UPDATE public_episode_samples SET revoked_at='2026-11-18T01:00:00Z' WHERE episode_id=1"
        )
    revoked_ep = guest_client.get("/api/public/episodes/1")
    assert revoked_ep.status_code == 401
    revoked_home = guest_client.get("/api/public/home")
    assert revoked_home.status_code == 200
    assert revoked_home.json()["samples"] == []
