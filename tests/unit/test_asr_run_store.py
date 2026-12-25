from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor

import pytest

from podcast_news_lab.asr.contracts import ASRJobIdentity
from podcast_news_lab.asr.run_store import ASREpisodeNotFound, ASRRunStore, ASRRunStoreError
from podcast_news_lab.db import Database


def run_store(tmp_path) -> tuple[ASRRunStore, Database, int, int]:
    database = Database(tmp_path / "library.sqlite3")
    database.migrate()
    with database.connect() as connection:
        profile_id = int(
            connection.execute(
                "SELECT id FROM asr_provider_profiles WHERE builtin_key='elevenlabs'"
            ).fetchone()[0]
        )
        credential_id = int(
            connection.execute(
                """
                INSERT INTO asr_provider_credentials(
                    profile_id, secret_account, label, created_at, updated_at
                ) VALUES (?, 'test-account', 'Test', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                RETURNING id
                """,
                (profile_id,),
            ).fetchone()[0]
        )
    return ASRRunStore(database), database, profile_id, credential_id


def identity() -> ASRJobIdentity:
    return ASRJobIdentity(
        job_id="a" * 64,
        audio_sha256="b" * 64,
        provider="elevenlabs",
        model="scribe_v2",
        config_sha256="c" * 64,
    )


def create(store: ASRRunStore, profile_id: int, credential_id: int, confirmation: str):
    return store.create_attempt(
        identity=identity(),
        confirmation_id=confirmation,
        profile_id=profile_id,
        credential_id=credential_id,
        requested_language="zh",
        audio_duration_seconds=6.006,
    )


def test_same_confirmation_is_idempotent_and_concurrent(tmp_path) -> None:
    store, database, profile_id, credential_id = run_store(tmp_path)

    with ThreadPoolExecutor(max_workers=4) as executor:
        results = list(
            executor.map(
                lambda _: create(store, profile_id, credential_id, "confirm-same-0001"),
                range(4),
            )
        )

    assert sum(created for _, created in results) == 1
    assert len({run["id"] for run, _ in results}) == 1
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 1


def test_explicit_rerun_reuses_identity_and_adds_attempt(tmp_path) -> None:
    store, database, profile_id, credential_id = run_store(tmp_path)
    first, first_created = create(store, profile_id, credential_id, "confirm-rerun-0001")
    second, second_created = create(store, profile_id, credential_id, "confirm-rerun-0002")

    assert first_created and second_created
    assert first["processing_job_id"] == second["processing_job_id"]
    assert [first["attempt"], second["attempt"]] == [1, 2]
    with database.connect() as connection:
        assert connection.execute("SELECT COUNT(*) FROM processing_jobs").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM asr_runs").fetchone()[0] == 2


def test_run_state_is_sanitized_and_unknown_stops(tmp_path) -> None:
    store, database, profile_id, credential_id = run_store(tmp_path)
    run, _ = create(store, profile_id, credential_id, "confirm-unknown-01")
    store.mark_running(run["id"])
    stopped = store.complete_failure(
        run["id"],
        request_outcome="unknown",
        error_category="transient",
        safe_to_failover=False,
        latency_ms=321,
        error_message="Request outcome unknown; explicit rerun required.",
    )

    assert stopped["status"] == "STOPPED"
    assert stopped["network_request_performed"] is True
    assert stopped["audio_uploaded"] is True
    assert stopped["safe_to_failover"] is False
    assert "provider_request_id_sha256" not in stopped
    with database.connect() as connection:
        job = connection.execute("SELECT status, asr_job_identity FROM processing_jobs").fetchone()
    assert tuple(job) == ("FAILED", "a" * 64)


def test_confirmation_id_rejects_unbounded_or_unsafe_values(tmp_path) -> None:
    store, _, profile_id, credential_id = run_store(tmp_path)

    with pytest.raises(ASRRunStoreError, match="confirmation_id"):
        create(store, profile_id, credential_id, "bad key")


def test_episode_run_query_rejects_unknown_episode(tmp_path) -> None:
    store, _, _, _ = run_store(tmp_path)

    with pytest.raises(ASREpisodeNotFound, match="Episode not found"):
        store.list_episode_runs(999_999)
