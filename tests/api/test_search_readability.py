"""Unlock admission for search and Ask retrieval (ADR 0001 §7 解锁范围补齐).

A visible processed episode keeps its transcript text out of search results and
Ask citations until the viewer unlocks it, processed it themselves, or the
episode is a published free sample.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database


class RecordingMailer:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        self.sent.append((email, code))


TERM = "quantum-tunneling-markunique"
OTHER_TERM = " Ordinary conversation continues here "


def _seed(database: Database, *, episode_id: int, term: str, processed: bool) -> None:
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO podcasts(id, title, author, feed_url, resolved_at) "
            "VALUES (?, ?, '作者', ?, '2026-11-01T00:00:00+00:00') "
            "ON CONFLICT(id) DO NOTHING",
            (episode_id, f"节目{episode_id}", f"https://feed.example.com/{episode_id}.rss"),
        )
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, guid, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, enclosure_type, rss_item_hash,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, '2026-11-01T00:00:00+00:00', '说明', 600,
                      'https://cdn.example.com/e.mp3', 'audio/mpeg', ?, ?, ?)
            """,
            (
                episode_id,
                episode_id,
                f"guid-{episode_id}",
                f"key-{episode_id}",
                f"第 {episode_id} 期",
                f"hash-{episode_id}",
                "2026-11-01T00:00:00+00:00",
                "2026-11-01T00:00:00+00:00",
            ),
        )
        connection.execute(
            "INSERT INTO corpus_episode_memberships(corpus_id, episode_id, added_at, "
            "last_seen_at) VALUES ((SELECT id FROM search_corpora WHERE slug='public'), "
            "?, '2026-11-01T00:00:00+00:00', '2026-11-01T00:00:00+00:00')",
            (episode_id,),
        )
        connection.execute(
            "INSERT INTO segments(episode_id, start_seconds, end_seconds, speaker, text, "
            "confidence) VALUES (?, 0, 60, '', ?, 1.0)",
            (episode_id, f"{term} {OTHER_TERM}"),
        )
        if processed:
            connection.execute(
                "INSERT INTO artifacts(episode_id, kind, path, status, created_at) "
                "VALUES (?, 'transcript_corrected', ?, 'succeeded', "
                "'2026-11-01T00:00:00+00:00')",
                (episode_id, f"transcripts/{episode_id}.corrected.md"),
            )
            connection.execute(
                "INSERT INTO transcript_chunks(episode_id, source_segment_id, position, "
                "start_seconds, end_seconds, text, source_layer, index_version, "
                "created_at, updated_at) "
                "VALUES (?, NULL, 0, 0, 60, ?, 'corrected', 'test-v1', "
                "'2026-11-01T00:00:00+00:00', '2026-11-01T00:00:00+00:00')",
                (episode_id, term),
            )


@pytest.fixture
def hosted(tmp_path):
    database = Database(tmp_path / "hosted.sqlite3")
    database.migrate()
    (tmp_path / "data" / "transcripts").mkdir(parents=True)
    for episode_id in (1, 2):
        (tmp_path / "data" / "transcripts" / f"{episode_id}.corrected.md").write_text(
            f"# 第 {episode_id} 期\n\n处理后的内容。", encoding="utf-8"
        )
    AccountService(AccountStore(database), secret=b"k" * 32, mailer=None).invite(
        "owner@example.com", role="admin"
    )
    AccountService(AccountStore(database), secret=b"k" * 32, mailer=None).invite(
        "member@example.com"
    )
    AccountService(AccountStore(database), secret=b"k" * 32, mailer=None).invite(
        "member2@example.com"
    )
    _seed(database, episode_id=1, term=f"locked {TERM}", processed=True)
    _seed(database, episode_id=2, term=f"sampled {TERM}", processed=True)
    _seed(database, episode_id=3, term=f"free {TERM}", processed=False)
    mailer = RecordingMailer()
    app = create_app(
        database_path=tmp_path / "hosted.sqlite3",
        data_root=tmp_path / "data",
        hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=True),
    )
    client = TestClient(app, base_url="https://testserver")
    with client:
        response = client.post(
            "/api/auth/request-code", json={"email": "member@example.com"}
        )
        assert response.status_code == 202
        verified = client.post(
            "/api/auth/verify",
            json={"email": "member@example.com", "code": mailer.sent[-1][1]},
        )
        assert verified.status_code == 200, verified.text
    client.database = database  # type: ignore[attr-defined]
    client.mailer = mailer  # type: ignore[attr-defined]
    # A separate logged-in member client for asserting non-admin views.
    member_client = TestClient(
        create_app(
            database_path=tmp_path / "hosted.sqlite3",
            data_root=tmp_path / "data",
            hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=True),
        ),
        base_url="https://testserver",
    )
    with member_client:
        response = member_client.post(
            "/api/auth/request-code", json={"email": "member2@example.com"}
        )
        assert response.status_code == 202
        login = member_client.post(
            "/api/auth/verify",
            json={"email": "member2@example.com", "code": mailer.sent[-1][1]},
        )
        assert login.status_code == 200, login.text
    client.member = member_client  # type: ignore[attr-defined]
    return client


def test_locked_transcript_stays_out_of_search_until_unlocked(hosted):
    before = hosted.get("/api/search/transcripts", params={"query": TERM, "limit": 50})
    assert before.status_code == 200
    episodes = {row["episode_id"] for row in before.json()}
    assert 1 not in episodes, "locked episode text must not leak"
    assert 3 in episodes, "unprocessed episode stays searchable"
    assert 2 not in episodes, "sample publication is admin-controlled"
    # Unlock the locked episode through the real paid flow.
    unlock = hosted.post("/api/episodes/1/unlock")
    assert unlock.status_code == 200, unlock.text
    after = hosted.get("/api/search/transcripts", params={"query": TERM, "limit": 50})
    assert {row["episode_id"] for row in after.json()} >= {1, 3}


def test_publishing_a_sample_opens_search_access_and_revocation_closes_it(hosted, tmp_path):
    mailer = hosted.mailer  # type: ignore[attr-defined]
    hosted.post("/api/auth/request-code", json={"email": "owner@example.com"})
    verified = hosted.post(
        "/api/auth/verify", json={"email": "owner@example.com", "code": mailer.sent[-1][1]}
    )
    assert verified.status_code == 200, verified.text
    published = hosted.post("/api/admin/public-samples", json={"episode_id": 2})
    assert published.status_code == 201, published.text
    member_client = hosted.member  # type: ignore[attr-defined]
    mailer = hosted.mailer  # type: ignore[attr-defined]
    visible = member_client.get("/api/search/transcripts", params={"query": TERM, "limit": 50})
    assert {row["episode_id"] for row in visible.json()} >= {2, 3}, "samples are free"
    assert 1 not in {row["episode_id"] for row in visible.json()}
    revoked = hosted.delete("/api/admin/public-samples/2")
    assert revoked.status_code == 200
    closed = member_client.get("/api/search/transcripts", params={"query": TERM, "limit": 50})
    assert {row["episode_id"] for row in closed.json()} == {3}


def test_ask_candidates_exclude_locked_transcript_text(hosted):
    from podcast_news_lab.ask.legacy_citation_store import LegacyCitationStore

    store = LegacyCitationStore(hosted.database)  # type: ignore[attr-defined]
    from podcast_news_lab.accounts.actor import Actor, acting_as

    with acting_as(Actor(user_id=2, hosted=True)):
        rows = store.search_segments(TERM, limit=20)
    assert {row["episode_id"] for row in rows} == {3}, rows
