"""Hosted users never see or change each other's personal data (ADR 0001)."""

import sqlite3
import sys
from datetime import UTC, datetime
from pathlib import Path

from fastapi.testclient import TestClient

from podcast_news_lab.accounts import AccountService, AccountStore
from podcast_news_lab.accounts.actor import Actor, acting_as, current_user_id
from podcast_news_lab.ai.provider_store import AIProviderStore
from podcast_news_lab.ai.run_store import AIRunStore
from podcast_news_lab.api.composition.accounts import HostedAccountsConfig
from podcast_news_lab.ask.history_store import EpisodeChatHistoryStore
from podcast_news_lab.db import Database
from podcast_news_lab.jobs import JobManager
from podcast_news_lab.jobs.store import ProcessingJobStore
from podcast_news_lab.schemas import EpisodeRecord

from .support import seeded_client


class RecordingMailer:
    def __init__(self) -> None:
        self.codes: dict[str, str] = {}

    def send_login_code(self, email: str, code: str, *, minutes: int) -> None:
        self.codes[email] = code


def hosted_users(tmp_path: Path) -> tuple[TestClient, TestClient, Database]:
    mailer = RecordingMailer()
    seeded = seeded_client(
        tmp_path, hosted_accounts=HostedAccountsConfig(mailer=mailer, cookie_secure=False)
    )
    database = Database(tmp_path / "library.sqlite3")
    accounts = AccountService(AccountStore(database), secret=b"t" * 32, mailer=None)
    # The fixture's pre-existing personal rows belong to user 1, the first administrator.
    for email in ("owner@example.com", "a@example.com", "b@example.com"):
        accounts.invite(email)
    clients = []
    for email in ("a@example.com", "b@example.com"):
        client = TestClient(seeded.app)
        assert client.post("/api/auth/request-code", json={"email": email}).status_code == 202
        verified = client.post(
            "/api/auth/verify", json={"email": email, "code": mailer.codes[email]}
        )
        assert verified.status_code == 200, verified.text
        clients.append(client)
    return clients[0], clients[1], database


def test_episode_state_lists_highlights_and_stats_are_per_user(tmp_path):
    alice, bob, _ = hosted_users(tmp_path)

    # A new hosted user starts with an empty personal library.
    assert alice.get("/api/episodes").json() == []
    assert bob.get("/api/episodes").json() == []

    assert (
        alice.put(
            "/api/episodes/1/state", json={"starred": True, "play_position_seconds": 42}
        ).status_code
        == 200
    )
    assert alice.get("/api/episodes/1").json()["state"]["starred"] == 1
    bob_state = bob.get("/api/episodes/1").json()["state"]
    assert bob_state["starred"] == 0 and bob_state["play_position_seconds"] == 0
    assert [item["id"] for item in alice.get("/api/episodes").json()] == [1]
    assert bob.get("/api/episodes").json() == []
    assert alice.get("/api/stats").json()["starred"] == 1
    assert bob.get("/api/stats").json()["starred"] == 0

    created = alice.post("/api/lists", json={"name": "同名列表"})
    assert created.status_code == 200, created.text
    list_id = created.json()["id"]
    assert "user_id" not in created.json()
    assert bob.get(f"/api/lists/{list_id}").status_code == 404
    assert bob.put(f"/api/lists/{list_id}/episodes/1").status_code == 404
    assert bob.delete(f"/api/lists/{list_id}").status_code == 404
    assert [item["id"] for item in bob.get("/api/lists").json()] == []
    # List names are unique per user, not across the server.
    assert bob.post("/api/lists", json={"name": "同名列表"}).status_code == 200
    assert alice.put(f"/api/lists/{list_id}/episodes/1").status_code == 200
    assert alice.get(f"/api/lists/{list_id}").json()["episode_count"] == 1

    highlight = alice.post(
        "/api/highlights",
        json={"episode_id": 1, "start_seconds": 1, "end_seconds": 2, "selected_text": "私人笔记"},
    ).json()
    assert [item["id"] for item in alice.get("/api/highlights").json()] == [highlight["id"]]
    assert bob.get("/api/highlights").json() == []
    assert bob.get("/api/episodes/1").json()["highlights"] == []
    assert bob.delete(f"/api/highlights/{highlight['id']}").status_code == 404
    assert alice.delete(f"/api/highlights/{highlight['id']}").status_code == 200


def test_episode_chat_history_is_per_user(tmp_path):
    alice, bob, _ = hosted_users(tmp_path)
    saved = alice.put(
        "/api/episodes/1/chat-history",
        json={"revision": 0, "messages": [{"id": "m1", "role": "user", "content": "只属于我"}]},
    )
    assert saved.status_code == 200, saved.text
    assert alice.get("/api/episodes/1/chat-history").json()["revision"] == 1
    assert bob.get("/api/episodes/1/chat-history").json() == {"revision": 0, "messages": []}


def test_new_episodes_reach_only_followers_and_removal_keeps_the_shared_catalog(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    assert alice.put("/api/podcasts/1/state", json={"following": True}).status_code == 200
    assert alice.get("/api/podcasts/1").json()["following"] == 1
    assert bob.get("/api/podcasts/1").json()["following"] == 0

    with acting_as(Actor(user_id=99, hosted=True)):  # e.g. a refresh started by anyone
        (new_id,) = database.upsert_episodes(
            1,
            [
                EpisodeRecord(
                    guid="new-guid",
                    episode_key="new-key",
                    title="订阅后的新单集",
                    published_at=datetime(2026, 10, 25, tzinfo=UTC),
                    enclosure_url="https://example.test/new.mp3",
                    rss_item_hash="new-hash",
                )
            ],
        )
    assert new_id in [item["id"] for item in alice.get("/api/episodes?state=inbox").json()]
    assert bob.get("/api/episodes?state=inbox").json() == []

    assert alice.delete(f"/api/episodes/{new_id}/library").status_code == 200
    assert new_id not in [item["id"] for item in alice.get("/api/episodes").json()]
    with sqlite3.connect(database.path) as connection:
        # Another user's removal never shrinks the server's shared catalog.
        assert (
            connection.execute(
                """SELECT COUNT(*) FROM corpus_episode_memberships m
               JOIN search_corpora c ON c.id=m.corpus_id
               WHERE c.slug='library' AND m.episode_id=?""",
                (new_id,),
            ).fetchone()[0]
            == 1
        )


def test_session_actor_reaches_background_threads_and_child_processes(tmp_path):
    database = Database(tmp_path / "jobs.sqlite3")
    database.migrate()
    seen: list[int] = []
    # close() cancels jobs that have not started, so each manager runs one job.
    in_thread = JobManager(database, tmp_path / "data", project_root=tmp_path)
    with acting_as(Actor(user_id=7, hosted=True)):
        in_thread.launch(
            kind="TEST", command=None, after_success=lambda: seen.append(current_user_id())
        )
    in_thread.close(wait=True)
    in_child = JobManager(database, tmp_path / "data", project_root=tmp_path)
    with acting_as(Actor(user_id=7, hosted=True)):
        job_id = in_child.launch(
            kind="TEST",
            command=[
                sys.executable,
                "-c",
                "import os; print(os.environ['PNLAB_ACTOR_USER_ID'], "
                "os.environ['PNLAB_ACTOR_HOSTED'])",
            ],
        )
    in_child.close(wait=True)
    assert seen == [7]
    with database.connect() as connection:
        log_path = connection.execute(
            "SELECT log_path FROM processing_jobs WHERE id=?", (job_id,)
        ).fetchone()[0]
    assert Path(log_path).read_text(encoding="utf-8").split() == ["7", "1"]


def test_chat_history_store_scopes_by_the_current_actor(tmp_path):
    from podcast_news_lab.schemas import PodcastRecord

    database = Database(tmp_path / "chat.sqlite3")
    database.migrate()
    podcast_id = database.upsert_podcast(
        PodcastRecord(
            title="t",
            feed_url="https://example.test/feed.xml",
            resolved_at=datetime(2026, 10, 25, tzinfo=UTC),
        )
    )
    (episode_id,) = database.upsert_episodes(
        podcast_id,
        [
            EpisodeRecord(
                guid="g",
                episode_key="k",
                title="t",
                published_at=datetime(2026, 10, 25, tzinfo=UTC),
                enclosure_url="https://example.test/e.mp3",
                rss_item_hash="h",
            )
        ],
    )
    store = EpisodeChatHistoryStore(database)
    with acting_as(Actor(user_id=2, hosted=True)):
        store.write(episode_id, 0, [{"role": "user", "content": "two"}])
        assert store.read(episode_id)["revision"] == 1
    with acting_as(Actor(user_id=3, hosted=True)):
        assert store.read(episode_id) == {"revision": 0, "messages": []}


def _upload_as(database: Database, user_id: int, digest: str, title: str) -> int:
    from podcast_news_lab.schemas import PodcastRecord

    with acting_as(Actor(user_id=user_id, hosted=True)):
        podcast_id = database.upsert_podcast(
            PodcastRecord(
                title="Local podcast imports",
                feed_url="local://podcast-news-lab/imports",
                resolved_at=datetime(2026, 10, 25, tzinfo=UTC),
            )
        )
        (episode_id,) = database.upsert_episodes(
            podcast_id,
            [
                EpisodeRecord(
                    guid=f"local:{digest}",
                    episode_key=f"local-audio:{digest}",
                    title=title,
                    published_at=datetime(2026, 10, 25, tzinfo=UTC),
                    enclosure_url=f"local:{digest}",
                    rss_item_hash=digest,
                )
            ],
        )
        database.upsert_episode_import_metadata(
            episode_id, source_type="local_upload", source_url=f"/uploads/{digest}.m4a"
        )
    with database.connect() as connection:
        connection.execute(
            """INSERT INTO segments(episode_id, start_seconds, end_seconds, text, confidence)
               VALUES (?, 0, 5, '私密录音里的独特词语甲乙丙', 0.9)""",
            (episode_id,),
        )
    return episode_id


def test_private_uploads_are_invisible_to_everyone_but_their_uploaders(tmp_path):
    alice, bob, database = hosted_users(tmp_path)  # alice is user 2, bob user 3
    private_id = _upload_as(database, 2, "a" * 64, "爱丽丝的私密录音")

    assert private_id in [item["id"] for item in alice.get("/api/episodes").json()]
    assert alice.get(f"/api/episodes/{private_id}").status_code == 200
    assert private_id not in [
        item["id"] for item in bob.get("/api/episodes?scope=catalog&podcast_id=2").json()
    ]
    for response in (
        bob.get(f"/api/episodes/{private_id}"),
        bob.get(f"/api/episodes/{private_id}/audio"),
        bob.put(f"/api/episodes/{private_id}/state", json={"starred": True}),
        bob.post(
            "/api/highlights",
            json={"episode_id": private_id, "selected_text": "偷看", "note": None},
        ),
    ):
        assert response.status_code == 404, response.text
    assert bob.get("/api/search", params={"query": "私密录音"}).json()["episodes"] == []
    assert alice.get(f"/api/search/preview/episode/{private_id}").status_code == 200
    assert bob.get(f"/api/search/preview/episode/{private_id}").status_code == 404
    assert [
        hit["episode_id"]
        for hit in alice.get("/api/search/transcripts", params={"query": "甲乙丙"}).json()
    ] == [private_id]
    assert bob.get("/api/search/transcripts", params={"query": "甲乙丙"}).json() == []

    # Uploading the same file again gives that uploader access as well.
    assert _upload_as(database, 3, "a" * 64, "鲍勃的同一个文件") == private_id
    assert bob.get(f"/api/episodes/{private_id}").status_code == 200


def test_private_import_is_published_by_a_public_import_and_never_hides_shared_items(tmp_path):
    alice, bob, database = hosted_users(tmp_path)

    def import_as(user_id: int, episode_id: int, visibility: str) -> None:
        with acting_as(Actor(user_id=user_id, hosted=True)):
            database.upsert_episode_import_metadata(
                episode_id,
                source_type="rss",
                source_url="https://example.test/feed.xml",
                visibility=visibility,
                request_origin="user",
                import_request_id=f"request-{user_id}-{visibility}",
            )

    from podcast_news_lab.schemas import PodcastRecord

    with acting_as(Actor(user_id=2, hosted=True)):
        # A feed nobody follows yet: the private import is the only user of its episodes.
        podcast_id = database.upsert_podcast(
            PodcastRecord(
                title="小众节目",
                feed_url="https://example.test/niche.xml",
                resolved_at=datetime(2026, 10, 25, tzinfo=UTC),
            )
        )
        (fresh_id,) = database.upsert_episodes(
            podcast_id,
            [
                EpisodeRecord(
                    guid="fresh",
                    episode_key="fresh",
                    title="新导入的单集",
                    published_at=datetime(2026, 10, 25, tzinfo=UTC),
                    enclosure_url="https://example.test/fresh.mp3",
                    rss_item_hash="fresh",
                )
            ],
        )
    import_as(2, fresh_id, "private")
    assert alice.get(f"/api/episodes/{fresh_id}").status_code == 200
    assert bob.get(f"/api/episodes/{fresh_id}").status_code == 404
    import_as(3, fresh_id, "public")
    assert bob.get(f"/api/episodes/{fresh_id}").status_code == 200
    assert alice.get(f"/api/episodes/{fresh_id}").status_code == 200

    # Episode 1 is already in other users' inboxes: a private import must not hide it.
    import_as(2, 1, "private")
    assert bob.get("/api/episodes/1").status_code == 200


def test_following_shows_the_show_in_updates_without_copying_it_into_the_library(tmp_path):
    alice, bob, _ = hosted_users(tmp_path)
    assert alice.get("/api/episodes?state=updates").json() == []

    assert alice.put("/api/podcasts/1/state", json={"following": True}).status_code == 200
    # Episodes cataloged before Alice followed carry no per-user row for her, yet a
    # followed show's episodes are exactly what Updates is for.
    updates = alice.get("/api/episodes?state=updates").json()
    assert [item["id"] for item in updates] == [1]
    assert updates[0]["in_library"] == 0, "following does not add the episode to her library"
    assert alice.get("/api/episodes").json() == []
    assert bob.get("/api/episodes?state=updates").json() == []

    # An explicit removal still wins over the follow.
    assert alice.put("/api/episodes/1/state", json={"starred": True}).status_code == 200
    assert alice.delete("/api/episodes/1/library").status_code == 200
    assert alice.get("/api/episodes?state=updates").json() == []


def _user_id(database: Database, email: str) -> int:
    user = AccountStore(database).user_by_email(email)
    assert user is not None
    return user.id


def test_questions_answers_and_job_inputs_are_per_user(tmp_path):
    alice, bob, database = hosted_users(tmp_path)
    provider = AIProviderStore(database).ensure_defaults()[0]
    jobs = ProcessingJobStore(database)
    with acting_as(Actor(user_id=_user_id(database, "a@example.com"), hosted=True)):
        AIRunStore(database).start(
            run_id="alice-question", task="ask", episode_id=None, question="只属于 Alice 的问题",
            input_sha256="x", provider=provider, prompt_version="v", citations=[],
            retrieval_run_id=None, started_at="2026-10-29T10:00:00+00:00",
        )
        jobs.create(job_id="alice-import", kind="IMPORT", command=["https://private.example/feed"],
                    log_path=tmp_path / "a.log", episode_id=None, podcast_id=None)
        jobs.create(job_id="alice-episode", kind="EPISODE_AI_PIPELINE", command=[],
                    log_path=tmp_path / "e.log", episode_id=1, podcast_id=None)

    assert [run["question"] for run in alice.get("/api/ai/runs").json()] == ["只属于 Alice 的问题"]
    assert alice.get("/api/ai/runs/alice-question").status_code == 200
    assert bob.get("/api/ai/runs").json() == []
    assert bob.get("/api/ai/runs/alice-question").status_code == 404

    assert {job["id"] for job in alice.get("/api/jobs").json()} == {"alice-import", "alice-episode"}
    assert bob.get("/api/jobs").json() == []
    assert bob.get("/api/jobs/alice-import").status_code == 404
    # Joining a shared episode's processing follows the first requester's job.
    assert bob.get("/api/jobs/alice-episode").status_code == 200


# Tables without a user_id column, each a deliberate decision (ADR 0001). A new table must be
# scoped with user_id or added here with its reason; ai_runs and processing_jobs once missed it.
UNSCOPED_TABLES = {
    # Shared catalog, discovery and processed content: the same for every user.
    "artifacts", "claims", "corpus_episode_memberships", "corpus_podcast_memberships",
    "discovery_collection_episodes", "discovery_collection_podcasts", "discovery_collections",
    "discovery_episode_rankings", "discovery_episode_snapshots", "discovery_podcast_rankings",
    "discovery_snapshot_failures", "discovery_snapshots", "episode_insights",
    "episode_shownotes_sources", "episodes", "feed_sync_states", "podcast_catalog_history",
    "podcast_catalog_history_requests", "podcast_popularity", "podcasts", "runs",
    "search_corpora", "segments", "selection_snapshot_items", "selection_snapshots", "sources",
    "stories", "transcript_chunks", "youtube_catalog_quarantine", "youtube_description_refresh",
    "youtube_description_revisions", "asr_runs",
    # Search indexes over shared content.
    "segment_search", "transcript_chunk_search",
    # Owned through a parent row that is scoped (clips, lists, retrieval runs, imports).
    "clip_list_memberships", "clip_shares", "clip_summaries", "list_shares",
    "retrieval_candidates", "episode_import_metadata",
    # Platform configuration and identity, admin-only or keyed by users.id itself.
    "admin_user_actions", "ai_provider_keys", "ai_provider_settings", "ai_providers",
    "asr_provider_credentials", "asr_provider_profiles",
    "auth_login_codes", "users", "schema_migrations",
    # Hashed account security/one-time grant markers contain no profile or content data.
    "auth_password_attempts", "account_welcome_grants",
    # Admin-published featured samples of public episodes; revocation is immediate
    # and guests read them through the strictly-public predicate (ADR 0001 游客预览).
    "public_episode_samples",
}


def test_every_table_is_scoped_or_deliberately_shared(tmp_path):
    database = Database(tmp_path / "schema.sqlite3")
    database.migrate()
    with database.connect() as connection:
        tables = [
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
        ]
        unscoped = {
            table
            for table in tables
            if not any(c[1] == "user_id" for c in connection.execute(f"PRAGMA table_info({table})"))
            # FTS5 shadow tables belong to their index.
            and not table.endswith(("_config", "_data", "_docsize", "_idx", "_content"))
        }
    assert unscoped == UNSCOPED_TABLES
    assert {"ai_runs", "processing_jobs"}.isdisjoint(unscoped)
