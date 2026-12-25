"""Credit rules agreed on 2026-10-27 (ADR 0001 §7): refunds, unlocking, accounts, Ask errors."""

from __future__ import annotations

from types import SimpleNamespace

import click
import pytest
import typer
from fastapi.testclient import TestClient

from podcast_news_lab.accounts import cli as accounts_cli
from podcast_news_lab.accounts.actor import Actor, acting_as
from podcast_news_lab.accounts.credits_service import CreditsService
from podcast_news_lab.accounts.credits_store import CreditsStore, CreditsUserNotFound
from podcast_news_lab.api.app import create_app
from podcast_news_lab.db import Database
from podcast_news_lab.episodes.detail_service import _without_processed_content
from podcast_news_lab.episodes.processing_service import (
    EpisodeProcessingService,
    EpisodeUnlockRequired,
)


@pytest.fixture
def database(tmp_path):
    database = Database(tmp_path / "credits.sqlite3")
    database.migrate()
    with database.transaction() as conn:
        conn.executemany(
            "INSERT INTO users (id, email, role, status, created_at) "
            "VALUES (?, ?, 'member', 'active', '2026-10-27')",
            [(user_id, f"u{user_id}@example.com") for user_id in range(1, 15)],
        )
        conn.execute(
            "INSERT INTO podcasts (id, title, feed_url, resolved_at) "
            "VALUES (1, 'Show', 'https://example.com/feed.xml', '2026-10-27')"
        )
        conn.execute(
            "INSERT INTO episodes (id, podcast_id, episode_key, title, published_at, "
            "duration_seconds, enclosure_url, rss_item_hash, created_at, updated_at) "
            "VALUES (5, 1, 'ep-5', '一期节目', '2026-10-22', 600.0, "
            "'https://example.com/5.mp3', 'h5', '2026-10-27', '2026-10-27')"
        )
    return database


class _Runs(CreditsStore):
    """Run outcomes without building full ASR rows."""

    statuses: dict[str, str] = {}

    def run_statuses(self, confirmation_ids):
        return {key: value for key, value in self.statuses.items() if key in confirmation_ids}


def _balance(store: CreditsStore, user_id: int) -> int:
    return int(store.get_or_create(user_id)["balance"])


# 2. A transcription that fails later is refunded, once ---------------------------------------


def test_a_failed_transcription_is_refunded_once_whenever_it_is_noticed(database):
    store = _Runs(database)
    credits = CreditsService(store)
    charged = credits.charge_processing(
        2, episode_id=5, title="一期节目", duration_seconds=600, confirmation_id="conf-a"
    )
    assert charged == 16 and _balance(store, 2) == 84

    store.statuses = {"conf-a": "RUNNING"}
    assert credits.settle(episode_id=5) == 0, "still running: nothing to settle"
    store.statuses = {"conf-a": "FAILED"}
    assert credits.settle(user_id=2) == 1
    assert credits.settle(episode_id=5) == 0, "the hook and the next balance read refund once"
    assert _balance(store, 2) == 100

    credits.charge_processing(
        2, episode_id=5, title="一期节目", duration_seconds=600, confirmation_id="conf-b"
    )
    store.statuses = {"conf-a": "FAILED", "conf-b": "SUCCEEDED"}
    assert credits.settle(user_id=2) == 0, "a transcript was delivered: no refund"
    assert _balance(store, 2) == 84


# 3. One charge per transcription; others unlock for 3 with a capped rebate ------------------


class _ASR:
    def __init__(self, result=None, error=None):
        self.result, self.error, self.calls = result, error, 0

    def start(self, *args, **kwargs):
        self.calls += 1
        if self.error:
            raise self.error
        return self.result


class _RunStore:
    def __init__(self, active=None):
        self.active = active

    def get_by_confirmation(self, confirmation_id):
        return None

    def get_active_episode_run(self, episode_id):
        return self.active

    def record_user_episode_request(self, **kwargs):
        return None


def _processing(database, credits, *, asr, runs=None, processed=False):
    return EpisodeProcessingService(
        database,
        SimpleNamespace(get_profile=lambda _id: {"active_for_tasks": ["episode_processing"]}),
        asr,
        runs or _RunStore(),
        None,
        active_ai_provider=lambda: {},
        validate_ai_provider=lambda _id: None,
        launch_job=lambda **_kwargs: "job",
        active_job=lambda *_args: None,
        has_source_transcript=lambda _id: processed,
        transcript_segments=lambda _id: [],
        credits=credits,
    )


def _start(service, confirmation="conf-1"):
    return service.start(
        5, mode="draft", include_ai=False, provider_id=None, asr_profile_id=1,
        confirm_asr=True, confirmation_id=confirmation,
    )  # fmt: skip


def test_only_the_request_that_starts_a_transcription_pays(database):
    store = CreditsStore(database)
    credits = CreditsService(store)
    fresh = {"id": "run-1", "deduplicated": False, "active_reused": False}

    with acting_as(Actor(user_id=2, hosted=True)):
        _start(_processing(database, credits, asr=_ASR(fresh)))
    assert _balance(store, 2) == 84

    # Joining a run already in progress costs nothing.
    with acting_as(Actor(user_id=3, hosted=True)):
        _start(_processing(database, credits, asr=_ASR(fresh), runs=_RunStore(active={"id": 1})))
    assert _balance(store, 3) == 100

    # Someone started it between the check and the start: the charge comes back.
    reused = {"id": "run-1", "deduplicated": True, "active_reused": True}
    with acting_as(Actor(user_id=4, hosted=True)):
        _start(_processing(database, credits, asr=_ASR(reused)), confirmation="conf-4")
    assert _balance(store, 4) == 100

    # Starting failed outright: refunded.
    with acting_as(Actor(user_id=6, hosted=True)), pytest.raises(RuntimeError):
        _start(_processing(database, credits, asr=_ASR(error=RuntimeError("down"))), "conf-6")
    assert _balance(store, 6) == 100

    # A processed episode is unlocked, not processed and paid for again.
    with acting_as(Actor(user_id=7, hosted=True)), pytest.raises(EpisodeUnlockRequired):
        _start(_processing(database, credits, asr=_ASR(fresh), processed=True), "conf-7")
    assert _balance(store, 7) == 100


def test_retrying_an_episode_already_paid_for_is_free_unless_the_charge_was_refunded(database):
    store = _Runs(database)
    credits = CreditsService(store)
    fresh = {"id": "run-1", "deduplicated": False, "active_reused": False}
    with acting_as(Actor(user_id=2, hosted=True)):
        _start(_processing(database, credits, asr=_ASR(fresh)), "conf-1")
        assert _balance(store, 2) == 84

        # The transcript arrived but the AI stage failed: the retry reuses what was paid for.
        store.statuses = {"conf-1": "SUCCEEDED"}
        _start(_processing(database, credits, asr=_ASR(fresh)), "conf-2")
        assert _balance(store, 2) == 84

    # A transcription that failed is refunded before the retry pays again, never both.
    with acting_as(Actor(user_id=3, hosted=True)):
        _start(_processing(database, credits, asr=_ASR(fresh)), "conf-3")
        store.statuses = {"conf-3": "FAILED"}
        _start(_processing(database, credits, asr=_ASR(fresh)), "conf-3b")
    assert _balance(store, 3) == 84
    assert credits.settle(user_id=3) == 0


def test_unlocking_costs_three_and_rebates_the_first_processor_up_to_what_they_paid(database):
    store = CreditsStore(database)
    credits = CreditsService(store)
    credits.charge_processing(
        2, episode_id=5, title="一期节目", duration_seconds=60, confirmation_id="conf-a"
    )  # the minimum price: 10 credits
    assert _balance(store, 2) == 90

    assert credits.unlock(2, 5, processed=True)["charged"] == 0, "the processor already has it"
    for unlocker in range(3, 15):  # 12 unlocks, but only 10 credits were paid
        assert credits.unlock(unlocker, 5, processed=True)["charged"] == 3
        assert _balance(store, unlocker) == 97
    assert credits.unlock(3, 5, processed=True)["charged"] == 0, "unlocked once, kept"
    assert _balance(store, 2) == 100, "rebates stop at the 10 credits the processor paid"
    assert credits.has_access(14, 5) and not credits.has_access(1, 5)


def test_episodes_processed_before_accounts_belong_to_the_owner(database):
    credits = CreditsService(CreditsStore(database))
    # Episode 5 has processed content but no request, charge or private upload: it was
    # processed by the owner before accounts existed.
    assert credits.has_access(1, 5), "the owner processed it"
    assert not credits.has_access(2, 5), "everyone else unlocks it"
    assert credits.unlock(1, 5, processed=True)["charged"] == 0

    credits.charge_processing(
        2, episode_id=5, title="一期节目", duration_seconds=60, confirmation_id="conf-b"
    )
    assert credits.has_access(2, 5) and not credits.has_access(1, 5), "a recorded processor wins"


def test_hosted_episode_pages_hide_processed_content_until_unlocked():
    payload = {
        "transcript_markdown": "全文",
        "sections": [{"title": "A"}],
        "segments": [{"text": "a"}],
        "sentences": [{"text": "a"}],
        "speaker_diarization": {"speakers": 2},
        "artifacts": [{"kind": "transcript_corrected"}],
        "insights": {"outline": ["x"], "summary": "s", "count": 3},
        "ai": {"knowledge": {"x": 1}, "review": {}, "cleanup": {}, "settings": {"enabled": True}},
        "quality": {"has_corrected": True, "workspace_ready": True, "has_audio": True},
        "episode": {"title": "一期节目", "description_html": "<p>说明</p>"},
    }
    locked = _without_processed_content(payload)
    assert locked["transcript_markdown"] == "" and locked["sections"] == []
    assert locked["speaker_diarization"] == {} and locked["artifacts"] == []
    assert locked["insights"] == {"outline": [], "summary": "", "count": None}
    assert locked["ai"]["knowledge"] is None and locked["ai"]["settings"] == {"enabled": True}
    assert locked["quality"]["workspace_ready"] is False and locked["quality"]["has_audio"]
    assert locked["episode"] == payload["episode"], "title and shownotes stay readable"


# 4. Credits never create accounts ------------------------------------------------------------


def test_credits_never_create_a_hosted_account(tmp_path):
    database = Database(tmp_path / "empty.sqlite3")
    database.migrate()
    store = CreditsStore(database)
    with acting_as(Actor(user_id=42, hosted=True)), pytest.raises(CreditsUserNotFound):
        store.get_or_create(42)
    with database.connect() as conn:
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0
    # The local app has one owner and no account system: only that owner row is ensured.
    assert store.get_or_create(1)["balance"] == 100
    with database.connect() as conn:
        users = [tuple(row) for row in conn.execute("SELECT id, role FROM users")]
    assert users == [(1, "admin")]


# 5. Ask keeps its error contract -------------------------------------------------------------


def test_a_rejected_question_is_a_400_and_costs_nothing(tmp_path, monkeypatch):
    database = Database(tmp_path / "ask.sqlite3")
    database.migrate()
    client = TestClient(create_app(tmp_path / "ask.sqlite3", tmp_path))

    def reject(self, request, **kwargs):
        raise ValueError("question is empty after normalization")

    monkeypatch.setattr("podcast_news_lab.ask.service.AskService.answer", reject)
    response = client.post("/api/ask", json={"question": "这期节目讲了什么？"})
    assert response.status_code == 400
    credits = client.get("/api/user/credits").json()
    assert credits["credits"]["balance"] == 100, "charged, then refunded"


# 1. Local testing balance -------------------------------------------------------------------


def test_admin_can_set_a_balance_through_the_ledger(database, capsys):
    context = typer.Context(click.Command("credits"))
    context.obj = SimpleNamespace(database=database)
    accounts_cli.adjust_credits(context, "1", add=None, set_to=99999, reason="本机测试额度")
    assert _balance(CreditsStore(database), 1) == 99999
    latest = CreditsStore(database).list_transactions(1, limit=1)[0]
    assert (latest["action_type"], latest["amount"], latest["title"]) == (
        "manual_adjustment", 99899, "本机测试额度"
    )  # fmt: skip
    assert "100 -> 99999" in capsys.readouterr().out


def test_a_hosted_user_unlocks_a_processed_episode_end_to_end(tmp_path):
    from tests.api.test_user_isolation import hosted_users

    alice, _bob, _database = hosted_users(tmp_path)
    before = alice.get("/api/episodes/1").json()
    assert before["access"] == {"locked": True, "unlock_cost": 3}
    assert before["quality"]["workspace_ready"] is False and before["transcript_markdown"] == ""

    processing = alice.post(
        "/api/episodes/1/process",
        json={"mode": "draft", "include_ai": False, "provider_id": None, "asr_profile_id": 1,
              "confirm_asr": True, "confirmation_id": "alice-reprocess"},
    )  # fmt: skip
    assert processing.status_code == 409 and "解锁" in processing.json()["detail"]

    unlocked = alice.post("/api/episodes/1/unlock")
    assert unlocked.status_code == 200 and unlocked.json()["charged"] == 3
    after = alice.get("/api/episodes/1").json()
    assert after["access"]["locked"] is False and after["transcript_markdown"]
    assert alice.post("/api/episodes/1/unlock").json()["charged"] == 0
    assert alice.get("/api/user/credits").json()["credits"]["balance"] == 97
    assert alice.post("/api/episodes/999/unlock").status_code == 404


def test_processed_content_beyond_the_page_also_needs_the_unlock(tmp_path):
    from tests.api.test_user_isolation import hosted_users

    alice, _bob, database = hosted_users(tmp_path)
    locked = [
        alice.get("/api/episodes/1/export/markdown"),
        alice.get("/api/episodes/1/translations"),
        alice.get("/api/episodes/1/speakers"),
        alice.post("/api/ask", json={"question": "这期讲了什么？", "episode_id": 1}),
        alice.post("/api/ask/stream", json={"question": "这期讲了什么？", "episode_id": 1}),
    ]
    assert [response.status_code for response in locked] == [402] * 5
    assert locked[0].json()["unlock_required"] is True
    assert alice.get("/api/user/credits").json()["credits"]["balance"] == 100, "nothing charged"

    assert alice.post("/api/episodes/1/unlock").status_code == 200
    assert alice.get("/api/episodes/1/export/markdown").status_code == 200
    assert alice.get("/api/episodes/1/translations").status_code == 200


def test_members_cannot_rewrite_shared_ai_results(tmp_path):
    from tests.api.test_user_isolation import hosted_users

    alice, _bob, _database = hosted_users(tmp_path)
    assert alice.post("/api/episodes/1/unlock").status_code == 200
    for path, body in (
        ("/api/episodes/1/ai", {"task": "knowledge"}),
        ("/api/episodes/1/summary-preview", {}),
    ):
        response = alice.post(path, json=body)
        assert response.status_code == 403 and "管理员" in response.json()["detail"], path


def test_translation_and_clip_ai_cost_one_credit_and_failures_are_refunded(tmp_path):
    from tests.api.test_user_isolation import hosted_users

    alice, _bob, database = hosted_users(tmp_path)
    assert alice.post("/api/episodes/1/unlock").status_code == 200
    # No model is configured, so the translation fails after the charge.
    failed = alice.post("/api/episodes/1/translations", json={"language_code": "en"})
    assert failed.status_code >= 400
    assert alice.get("/api/user/credits").json()["credits"]["balance"] == 97
    with database.connect() as connection:
        rows = connection.execute(
            "SELECT amount, action_type FROM credit_transactions "
            "WHERE reference_id LIKE 'ai:translation:%' ORDER BY id"
        ).fetchall()
    assert [(row["amount"], row["action_type"]) for row in rows] == [
        (-1, "ai_feature_use"),
        (1, "manual_adjustment"),
    ]

    # AI clip ranges are billed the same way.
    ranged = alice.post(
        "/api/episodes/1/clip-range", json={"anchor_id": 0, "provider_id": 1, "confirmed": True}
    )
    assert ranged.status_code >= 400
    assert alice.get("/api/user/credits").json()["credits"]["balance"] == 97
    with database.connect() as connection:
        assert connection.execute(
            "SELECT COUNT(*) FROM credit_transactions WHERE reference_id LIKE 'ai:clip_range:%'"
        ).fetchone()[0] == 2


def test_older_processed_episodes_without_the_artifact_row_are_locked_too(tmp_path):
    from tests.api.test_user_isolation import hosted_users

    alice, _bob, database = hosted_users(tmp_path)
    # Episodes processed by older pipelines keep their transcript file and AI knowledge but have
    # no transcript_corrected artifact row; the page hides them, so every other route must too.
    with database.connect() as connection:
        connection.execute(
            "DELETE FROM artifacts WHERE episode_id=1 AND kind='transcript_corrected'"
        )
    assert alice.get("/api/episodes/1").json()["access"]["locked"] is True
    assert alice.get("/api/episodes/1/export/markdown").status_code == 402
    chat = alice.post("/api/ask", json={"question": "讲了什么？", "episode_id": 1})
    assert chat.status_code == 402
