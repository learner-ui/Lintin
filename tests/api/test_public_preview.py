"""Guest preview surface: explicit public reads, private 404 parity, sample gating."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore
from podcast_news_lab.api.app import create_app
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.db import Database
from podcast_news_lab.public_view.access import is_public_read


def test_member_cannot_revoke_a_sample(guest):
    database = guest.database
    _seed_podcast(database)
    _seed_episode(database, episode_id=1)
    with database.transaction() as connection:
        connection.execute(
            "INSERT INTO public_episode_samples(episode_id,published_by,published_at) "
            "VALUES(1,1,'2026-11-01')"
        )
    guest.post("/api/auth/request-code", json={"email": "member@example.test"})
    code = guest.mailer.sent[-1][1]
    assert (
        guest.post(
            "/api/auth/verify", json={"email": "member@example.test", "code": code}
        ).status_code
        == 200
    )
    assert guest.delete("/api/admin/public-samples/1").status_code == 403
    with database.connect() as connection:
        assert (
            connection.execute("SELECT revoked_at FROM public_episode_samples").fetchone()[0]
            is None
        )


def test_public_workspace_does_not_leak_raw_transcript_before_processing(guest):
    _seed_podcast(guest.database)
    _seed_episode(guest.database, episode_id=1, segments=["private-to-the-reader-raw-marker"])
    payload = guest.get("/api/public/episodes/1")
    assert payload.status_code == 401
    assert "private-to-the-reader-raw-marker" not in payload.text
    metadata = guest.get("/api/public/episodes/1/metadata")
    assert metadata.status_code == 200
    assert "private-to-the-reader-raw-marker" not in metadata.text
    assert "detail" not in metadata.json()


def test_guest_translations_are_completed_sample_content_and_never_mutate_runs(guest):
    database = guest.database
    _seed_podcast(database)
    _seed_episode(database, episode_id=1)
    _seed_episode(database, episode_id=2, private_for=1)
    with database.transaction() as c:
        c.execute(
            "INSERT INTO public_episode_samples(episode_id,published_at) VALUES(1,'2026-11-01')"
        )
        for key, episode_id, status, task in [
            ("ready", 1, "SUCCEEDED", "episode_translation_en"),
            ("running", 1, "RUNNING", "episode_translation_ja"),
            ("private", 2, "SUCCEEDED", "episode_translation_en"),
        ]:
            output = {"summary": key, "transcript": []}
            c.execute(
                "INSERT INTO ai_runs(id,task,episode_id,input_sha256,provider_name,base_url,"
                "api_mode,model,reasoning_effort,prompt_version,status,started_at,output_json) "
                "VALUES(?,?,?,'hash','private-provider','https://private.example.test',"
                "'chat_completions','private-model','default','v1',?,'2026-01-01',?)",
                (key, task, episode_id, status, json.dumps(output)),
            )
    response = guest.get("/api/public/episodes/1/translations")
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    rows = response.json()
    assert len(rows) == 1 and rows[0]["language_code"] == "en"
    assert rows[0]["output"]["summary"] == "ready"
    assert "private-provider" not in response.text and "private-model" not in response.text
    assert guest.get("/api/public/episodes/2/translations").status_code == 404
    assert guest.get("/api/public/episodes/404/translations").status_code == 404
    assert guest.post("/api/public/episodes/1/translations", json={}).status_code == 401
    assert guest.post("/api/episodes/1/translations", json={}).status_code == 401
    with database.transaction() as c:
        assert c.execute("SELECT status FROM ai_runs WHERE id='running'").fetchone()[0] == "RUNNING"
        c.execute("UPDATE public_episode_samples SET revoked_at='2026-11-05' WHERE episode_id=1")
    assert guest.get("/api/public/episodes/1/translations").status_code == 401


def test_public_related_loads_separately_and_cannot_reveal_private_content(guest):
    _seed_podcast(guest.database)
    _seed_episode(guest.database, episode_id=1, title="科技与未来 第一集")
    _seed_episode(guest.database, episode_id=2, title="科技与未来 第二集")
    _seed_episode(guest.database, episode_id=3, title="科技与未来 私有集", private_for=1)
    with guest.database.transaction() as connection:
        connection.execute(
            "INSERT INTO public_episode_samples(episode_id,published_by,published_at) "
            "VALUES(1,1,'2026-11-01')"
        )
    response = guest.get("/api/public/episodes/1?include_related=false")
    assert response.status_code == 200
    assert response.json()["detail"]["related"] == []
    related = guest.get("/api/public/episodes/1/related")
    assert related.status_code == 200
    assert related.headers["cache-control"] == "no-store"
    assert [item["id"] for item in related.json()] == [2]
    assert guest.get("/api/public/episodes/3/related").status_code == 404
    assert guest.get("/api/public/episodes/2/related").status_code == 401
    assert guest.get("/api/public/episodes/99999/related").status_code == 404
    assert guest.post("/api/public/episodes/1/related", json={}).status_code == 401


def test_public_podcast_pagination_uses_the_same_row_contract_and_filters_private(guest):
    _seed_podcast(guest.database)
    for id in range(1, 5):
        _seed_episode(
            guest.database, episode_id=id, title=f"Public {id}", private_for=1 if id == 4 else None
        )
    newest = guest.get("/api/public/podcasts/1/episodes?limit=2&sort=newest")
    assert newest.status_code == 200
    assert [x["id"] for x in newest.json()] == [3, 2]
    assert newest.json()[0]["podcast_title"] == "科技早知道"
    assert [
        x["id"] for x in guest.get("/api/public/podcasts/1/episodes?limit=2&offset=2").json()
    ] == [1]
    assert [x["id"] for x in guest.get("/api/public/podcasts/1/episodes?sort=oldest").json()] == [
        1,
        2,
        3,
    ]


def test_private_only_podcast_is_absent_from_public_search(guest):
    _seed_podcast(guest.database, title="hidden-podcast-marker")
    _seed_episode(guest.database, episode_id=1, private_for=1)
    response = guest.get("/api/public/search?q=hidden-podcast-marker")
    assert response.status_code == 200
    assert response.json()["podcasts"] == [] and response.json()["episodes"] == []


def test_stale_public_corpus_membership_cannot_leak_private_episode_through_discovery(guest):
    from podcast_news_lab.discovery.store import SQLiteDiscoveryStore

    _seed_podcast(guest.database)
    _seed_episode(guest.database, episode_id=1, title="public-visible")
    _seed_episode(guest.database, episode_id=2, title="private-hidden-marker", private_for=1)
    store = SQLiteDiscoveryStore(guest.database)
    store.replace_editorial_collection(collection_id="qa", name="QA", episode_ids=(1, 2))
    for path in [
        "/api/discovery/podcasts/1/episodes",
        "/api/discovery/collections/qa",
        "/api/public/home",
    ]:
        response = guest.get(path)
        assert response.status_code == 200, response.text
        assert "private-hidden-marker" not in response.text


class RecordingMailer:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        self.sent.append((email, code))


def _hosted_app(tmp_path, mailer) -> TestClient:
    app = create_app(
        database_path=tmp_path / "hosted.sqlite3",
        data_root=tmp_path / "data",
        hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=True, self_signup=True),
    )
    return TestClient(app, base_url="https://testserver")


def _seed_podcast(database: Database, *, podcast_id: int = 1, title: str = "科技早知道") -> None:
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO podcasts(id, title, author, description, image_url, feed_url, resolved_at)
            VALUES (?, ?, '主播小张', '一档科技节目', 'https://img.example.com/p1.jpg',
                    'https://feed.example.com/p1.rss', '2026-11-01T00:00:00+00:00')
            """,
            (podcast_id, title),
        )


def _seed_episode(
    database: Database,
    *,
    episode_id: int,
    podcast_id: int = 1,
    title: str = "第 1 期：开始之前",
    description: str = "这一期聊了开始之前的故事。",
    published_at: str = "2026-11-01T00:00:00+00:00",
    public_corpus: bool = True,
    private_for: int | None = None,
    segments: list[str] | None = None,
) -> None:
    with database.transaction() as connection:
        connection.execute(
            """
            INSERT INTO episodes(
                id, podcast_id, guid, episode_key, title, published_at, description,
                duration_seconds, enclosure_url, enclosure_type, rss_item_hash,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1800, 'https://cdn.example.com/e.mp3',
                      'audio/mpeg', ?, '2026-11-01T00:00:00+00:00',
                      '2026-11-01T00:00:00+00:00')
            """,
            (
                episode_id,
                podcast_id,
                f"guid-{episode_id}",
                f"key-{episode_id}",
                title,
                published_at,
                description,
                f"hash-{episode_id}",
            ),
        )
        if public_corpus:
            connection.execute(
                "INSERT INTO corpus_episode_memberships(corpus_id, episode_id, added_at, "
                "last_seen_at) VALUES ((SELECT id FROM search_corpora WHERE slug='public'), "
                "?, ?, ?)",
                (episode_id, "2026-11-01T00:00:00+00:00", "2026-11-01T00:00:00+00:00"),
            )
            connection.execute(
                "INSERT INTO corpus_podcast_memberships(corpus_id, podcast_id, "
                "discovery_source, added_at, last_seen_at) VALUES ("
                "(SELECT id FROM search_corpora WHERE slug='public'), ?, 'test', "
                "'2026-11-01T00:00:00+00:00', '2026-11-01T00:00:00+00:00') "
                "ON CONFLICT(corpus_id, podcast_id) DO NOTHING",
                (podcast_id,),
            )
        if private_for is not None:
            connection.execute(
                "INSERT INTO episode_private_access(user_id, episode_id, created_at) "
                "VALUES (?, ?, '2026-11-01T00:00:00+00:00')",
                (private_for, episode_id),
            )
        for index, text in enumerate(segments or []):
            connection.execute(
                "INSERT INTO segments(episode_id, start_seconds, end_seconds, speaker, text, "
                "confidence) VALUES (?, ?, ?, '', ?, 1.0)",
                (episode_id, index * 10.0, index * 10.0 + 9.0, text),
            )


@pytest.fixture
def guest(tmp_path):
    database = Database(tmp_path / "hosted.sqlite3")
    database.migrate()
    # Hosted servers seed their first admin out of band; tests do the same directly.
    AccountService(AccountStore(database), secret=b"k" * 32, mailer=None).invite(
        "admin@example.com", role="admin"
    )
    mailer = RecordingMailer()
    client = _hosted_app(tmp_path, mailer)
    client.database = database  # type: ignore[attr-defined]
    client.mailer = mailer  # type: ignore[attr-defined]
    client.data_root = tmp_path / "data"  # type: ignore[attr-defined]
    return client


def test_guest_read_allowlist_is_default_deny(guest):
    assert guest.get("/api/health").status_code == 200
    # Public reads succeed without a cookie.
    assert guest.get("/api/public/config").status_code == 200
    assert guest.get("/api/public/home").status_code == 200
    assert guest.get("/api/public/search?q=%E7%A7%91%E6%8A%80").status_code == 200
    # Writes and unknown personal paths never become guest reads.
    for method, path in (
        ("post", "/api/public/home"),
        ("delete", "/api/public/samples"),
        ("put", "/api/public/episodes/1"),
        ("post", "/api/episodes/1/state"),
        ("get", "/api/episodes"),
        ("get", "/api/episodes/1"),
        ("get", "/api/user/credits"),
        ("get", "/api/user/queue"),
        ("get", "/api/podcasts"),
        ("get", "/api/public/admin-unknown"),
    ):
        kwargs = {"json": {}} if method in {"post", "put"} else {}
        response = getattr(guest, method)(path, **kwargs)
        assert response.status_code == 401, (method, path, response.status_code)


def test_guest_home_serves_public_rails_without_personal_semantics(guest):
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(database, episode_id=1, title="第 1 期：开场")
    _seed_episode(
        database,
        episode_id=2,
        title="第 2 期：继续",
        published_at="2026-11-02T00:00:00+00:00",
    )
    payload = guest.get("/api/public/home").json()
    assert payload["metadata"]["public_podcast_count"] >= 1
    assert isinstance(payload["collections"], list)
    assert isinstance(payload["popular_episodes"], list)
    assert payload["for_you"] == []
    assert payload["samples"] == []
    # The user-1 personal shelf never appears for guests.
    assert guest.get("/api/public/home").headers["cache-control"] == "no-store"


def test_guest_non_sample_requires_login_and_private_ids_are_404(guest, tmp_path):
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(
        database,
        episode_id=1,
        segments=["欢迎收听这一期节目。" * 60],
    )
    (tmp_path / "data" / "transcripts").mkdir(parents=True)
    (tmp_path / "data" / "transcripts" / "1.corrected.md").write_text(
        "# 第 1 期\n\n完整逐字稿内容不应该出现在游客预览里。", encoding="utf-8"
    )
    # A private episode with a guessed id looks exactly like an unknown one.
    _seed_episode(
        database,
        episode_id=99,
        title="私有上传",
        public_corpus=False,
        private_for=2,
    )
    response = guest.get("/api/public/episodes/1")
    assert response.status_code == 401
    assert response.json()["login_required"] is True
    metadata = guest.get("/api/public/episodes/1/metadata")
    assert metadata.status_code == 200
    assert metadata.json()["episode"]["id"] == 1
    assert "完整逐字稿" not in metadata.text
    assert "欢迎收听" not in metadata.text
    assert "detail" not in metadata.json()
    for missing in (99, 12345):
        response = guest.get(f"/api/public/episodes/{missing}")
        assert response.status_code == 404, missing
        assert response.json()["detail"] == "Episode not found"
        assert guest.get(f"/api/public/episodes/{missing}/metadata").status_code == 404


def test_published_sample_reads_free_then_revokes_and_privatizes(guest):
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(database, episode_id=1, segments=["样例逐字稿开头。"])
    (guest.data_root / "transcripts").mkdir(parents=True)  # type: ignore[attr-defined]
    (guest.data_root / "transcripts" / "1.corrected.md").write_text(  # type: ignore[attr-defined]
        "# 第 1 期\n\n样例全文。", encoding="utf-8"
    )
    mailer = guest.mailer  # type: ignore[attr-defined]
    # Admin publishes through the admin route (login as the seeded admin below).
    assert (
        guest.post("/api/auth/request-code", json={"email": "admin@example.com"}).status_code == 202
    )
    admin = guest.post(
        "/api/auth/verify", json={"email": "admin@example.com", "code": mailer.sent[-1][1]}
    )
    assert admin.status_code == 200, admin.text
    published = guest.post("/api/admin/public-samples", json={"episode_id": 1, "note": "首页精选"})
    assert published.status_code == 201, published.text
    payload = guest.get("/api/public/episodes/1").json()
    assert payload["sample"] is True and payload["locked"] is False
    assert payload["detail"]["sentences"], "samples expose the full read model"
    home = guest.get("/api/public/home").json()
    assert [sample["id"] for sample in home["samples"]] == [1]
    # A member reads the same sample without paying: the unlock gates let it pass.
    detail = guest.get("/api/public/episodes/1")
    assert detail.json()["detail"].get("access") is None
    # Revoke immediately removes public availability.
    revoked = guest.delete("/api/admin/public-samples/1")
    assert revoked.status_code == 200
    after = guest.get("/api/public/episodes/1")
    assert after.status_code == 401 and after.json()["login_required"] is True
    assert "样例全文" not in after.text


def test_sample_routes_require_admin_and_private_episodes_refuse_publication(guest):
    mailer = guest.mailer  # type: ignore[attr-defined]
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(database, episode_id=7, public_corpus=False, private_for=2)
    assert guest.post("/api/admin/public-samples", json={"episode_id": 1}).status_code == 401
    guest.post("/api/auth/request-code", json={"email": "admin@example.com"})
    admin = guest.post(
        "/api/auth/verify", json={"email": "admin@example.com", "code": mailer.sent[-1][1]}
    )
    token_cookie = admin.cookies.get("lintin_session")
    assert token_cookie
    # A private upload cannot become a sample even by its owner-admin.
    refused = guest.post("/api/admin/public-samples", json={"episode_id": 7})
    assert refused.status_code == 404
    assert guest.get("/api/public/episodes/7").status_code == 404


def test_guest_search_is_metadata_only_and_bounded(guest):
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(database, episode_id=1, title="第 1 期：开始之前")
    _seed_episode(database, episode_id=2, title="第 2 期：另一档", description="提到开始之前")
    result = guest.get("/api/public/search", params={"q": "开始之前"}).json()
    assert {row["id"] for row in result["episodes"]} == {1, 2}
    assert result["podcasts"] == []
    wildcard = guest.get("/api/public/search", params={"q": "%"}).json()
    assert wildcard["episodes"] == [], "LIKE wildcards must not bypass the literal match"
    payload = guest.get("/api/public/search", params={"q": "期", "limit": 1, "offset": 1}).json()
    assert len(payload["episodes"]) <= 1


def test_guest_podcast_page_lists_public_episodes_only(guest):
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(database, episode_id=1)
    _seed_episode(database, episode_id=2, public_corpus=False, private_for=2)
    payload = guest.get("/api/public/podcasts/1").json()
    assert payload["podcast"]["title"] == "科技早知道"
    assert payload["podcast"]["feed_url"] == "https://feed.example.com/p1.rss"
    assert [row["id"] for row in payload["episodes"]] == [1]
    assert guest.get("/api/public/podcasts/404").status_code == 404
    assert guest.get("/api/public/podcasts/999999999").status_code == 404


def test_public_audio_follows_publisher_and_never_relays_for_guests(guest):
    database = guest.database  # type: ignore[attr-defined]
    _seed_podcast(database)
    _seed_episode(database, episode_id=1)
    plain = guest.get("/api/episodes/1/audio", follow_redirects=False)
    assert plain.status_code == 307
    assert plain.headers["location"] == "https://cdn.example.com/e.mp3"
    relay = guest.get("/api/episodes/1/audio", params={"relay": "1"}, follow_redirects=False)
    assert relay.status_code == 401
    # Private and unknown episodes stay 404 for guest audio too.
    _seed_episode(database, episode_id=9, public_corpus=False, private_for=3)
    assert guest.get("/api/episodes/9/audio", follow_redirects=False).status_code == 404


def test_guest_range_playback_is_same_origin_and_keeps_private_audio_hidden(guest, monkeypatch):
    _seed_podcast(guest.database)
    _seed_episode(guest.database, episode_id=1)
    _seed_episode(guest.database, episode_id=9, public_corpus=False, private_for=3)
    calls = []

    def stream(url, **kwargs):
        calls.append(kwargs)
        return (
            iter([b"ab"]),
            {"Content-Type": "audio/mpeg", "Content-Range": "bytes 0-1/100", "Content-Length": "2"},
            206,
        )

    monkeypatch.setattr("podcast_news_lab.episodes.media_api.open_audio_relay", stream)
    response = guest.get("/api/episodes/1/audio?stream=1", headers={"Range": "bytes=0-1"})
    assert response.status_code == 206 and response.content == b"ab"
    assert response.headers["Content-Range"] == "bytes 0-1/100"
    assert calls == [{"byte_range": "bytes=0-1", "if_range": None, "method": "GET"}]
    assert guest.get("/api/episodes/9/audio?stream=1").status_code == 404
    assert len(calls) == 1


def test_allowlist_matcher_rejects_variants():
    assert is_public_read("/api/public/home", "GET")
    assert is_public_read("/api/public/home", "HEAD")
    assert not is_public_read("/api/public/home", "POST")
    assert not is_public_read("/api/public/", "GET")
    assert not is_public_read("/api/public/episodes/1/state", "PUT")
    assert not is_public_read("/api/public/episodes/-1", "GET")
    assert not is_public_read("/api/episodes/1/audio", "DELETE")
    assert not is_public_read("/api/auth/me", "GET"), "PUBLIC_PATHS handles auth separately"
    # Public discovery reads are allowed; the personal home composition is not.
    assert is_public_read("/api/discovery/podcasts", "GET")
    assert is_public_read("/api/discovery/collections/ref-01", "GET")
    assert is_public_read("/api/discovery/podcasts/3/episodes", "GET")
    assert not is_public_read("/api/discovery/home", "GET")
    assert not is_public_read("/api/discovery/collections/ref-01/x", "GET")


def test_local_mode_has_no_public_surface(tmp_path):
    app = create_app(tmp_path / "local.sqlite3", tmp_path / "data")
    with TestClient(app) as client:
        assert client.get("/api/public/home").status_code in {404, 405}
        assert client.get("/api/episodes").status_code == 200, "local mode keeps its owner"
