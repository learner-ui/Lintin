from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from datetime import UTC, datetime
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id
from podcast_news_lab.asr.contracts import ASRJobIdentity
from podcast_news_lab.db import Database

_CONFIRMATION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$")


class ASRRunStoreError(ValueError):
    pass


class ASRRunNotFound(ASRRunStoreError):
    pass


class ASREpisodeNotFound(ASRRunStoreError):
    pass


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


def validate_confirmation_id(confirmation_id: str) -> None:
    if not _CONFIRMATION_ID.fullmatch(confirmation_id):
        raise ASRRunStoreError("confirmation_id must be 8-128 safe characters")


def _public_run(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    run = dict(row)
    run.pop("provider_request_id_sha256", None)
    run["safe_to_failover"] = (
        None if run["safe_to_failover"] is None else bool(run["safe_to_failover"])
    )
    run["network_request_performed"] = bool(run["network_request_performed"])
    run["audio_uploaded"] = bool(run["audio_uploaded"])
    run["capabilities"] = json.loads(run.pop("capabilities_json"))
    return run


def _episode_public_run(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    run = _public_run(row)
    run.pop("confirmation_id", None)
    run.pop("credential_id", None)
    return run


class ASRRunStore:
    """Persist one ASR task identity plus user-authorized attempt history."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def get_run(self, run_id: str) -> dict[str, Any]:
        with self.database.connect() as connection:
            row = connection.execute("SELECT * FROM asr_runs WHERE id=?", (run_id,)).fetchone()
        if row is None:
            raise ASRRunNotFound("ASR run not found")
        return _public_run(row)

    def get_by_confirmation(self, confirmation_id: str) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM asr_runs WHERE confirmation_id=?", (confirmation_id,)
            ).fetchone()
        return _public_run(row) if row is not None else None

    def get_active_episode_run(self, episode_id: int) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT run.* FROM asr_runs run
                JOIN processing_jobs job ON job.id=run.processing_job_id
                WHERE run.episode_id=? AND run.purpose='EPISODE_TRANSCRIPTION'
                  AND job.status IN ('PENDING', 'RUNNING')
                ORDER BY run.created_at DESC LIMIT 1
                """,
                (episode_id,),
            ).fetchone()
        return _public_run(row) if row is not None else None

    def count_user_active_episode_runs(self, user_id: int | None = None) -> dict[str, int]:
        """Return the current user's active (RUNNING + PENDING) episode ASR job counts."""
        uid = current_actor().user_id if user_id is None else int(user_id)
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT
                    COALESCE(
                        SUM(CASE WHEN job.status = 'RUNNING' THEN 1 ELSE 0 END), 0
                    ) AS running_count,
                    COALESCE(
                        SUM(CASE WHEN job.status = 'PENDING' THEN 1 ELSE 0 END), 0
                    ) AS queued_count,
                    COUNT(DISTINCT run.processing_job_id) AS active_count
                FROM asr_runs run
                JOIN processing_jobs job ON job.id = run.processing_job_id
                JOIN user_episode_processing_requests req ON req.asr_run_id = run.id
                WHERE req.user_id = ?
                  AND run.purpose = 'EPISODE_TRANSCRIPTION'
                  AND job.status IN ('PENDING', 'RUNNING')
                """,
                (uid,),
            ).fetchone()
        if row is None:
            return {"user_id": uid, "running": 0, "queued": 0, "active": 0}
        return {
            "user_id": uid,
            "running": int(row["running_count"] or 0),
            "queued": int(row["queued_count"] or 0),
            "active": int(row["active_count"] or 0),
        }

    def list_episode_runs(self, episode_id: int, *, limit: int = 20) -> list[dict[str, Any]]:
        """Return redacted episode transcription attempts with their job outcome."""
        bounded_limit = min(max(limit, 1), 100)
        with self.database.connect() as connection:
            episode = connection.execute(
                "SELECT 1 FROM episodes WHERE id=?",
                (episode_id,),
            ).fetchone()
            if episode is None:
                raise ASREpisodeNotFound("Episode not found")
            rows = connection.execute(
                """
                SELECT run.*,
                       profile.display_name AS provider_profile_name,
                       job.status AS processing_status,
                       job.stage AS processing_stage,
                       job.error_message AS processing_error_message,
                       job.finished_at AS processing_finished_at
                FROM asr_runs run
                JOIN processing_jobs job ON job.id=run.processing_job_id
                LEFT JOIN asr_provider_profiles profile
                  ON profile.id=run.provider_profile_id
                WHERE run.episode_id=? AND run.purpose='EPISODE_TRANSCRIPTION'
                ORDER BY run.created_at DESC, run.attempt DESC
                LIMIT ?
                """,
                (episode_id, bounded_limit),
            ).fetchall()
        return [_episode_public_run(row) for row in rows]

    def list_runs(
        self,
        profile_id: int,
        *,
        purpose: str = "PAID_VERIFICATION",
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        bounded_limit = min(max(limit, 1), 100)
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT * FROM asr_runs
                WHERE provider_profile_id=? AND purpose=?
                ORDER BY created_at DESC, attempt DESC
                LIMIT ?
                """,
                (profile_id, purpose, bounded_limit),
            ).fetchall()
        return [_public_run(row) for row in rows]

    def record_user_episode_request(
        self,
        *,
        run_id: str,
        episode_id: int,
        mode: str,
        include_ai: bool,
        now: datetime | None = None,
    ) -> None:
        actor = current_actor()
        """Record the explicit episode-detail action that authorized one ASR run."""
        if mode not in {"draft", "faithful"}:
            raise ASRRunStoreError("unsupported episode processing mode")
        timestamp = _iso(now or _utc_now())
        with self.database.connect() as connection:
            run = connection.execute(
                """
                SELECT id FROM asr_runs
                WHERE id=? AND episode_id=? AND purpose='EPISODE_TRANSCRIPTION'
                """,
                (run_id, episode_id),
            ).fetchone()
            if run is None:
                raise ASRRunStoreError("ASR run does not match this episode request")
            connection.execute(
                """
                INSERT INTO user_episode_processing_requests(
                    asr_run_id, episode_id, user_id, actor_scope, mode, include_ai, requested_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(asr_run_id) DO UPDATE SET
                    user_id=excluded.user_id,
                    actor_scope=excluded.actor_scope,
                    mode=excluded.mode,
                    include_ai=excluded.include_ai
                """,
                (
                    run_id,
                    episode_id,
                    actor.user_id,
                    "authenticated_user" if actor.hosted else "local_user",
                    mode,
                    int(include_ai),
                    timestamp,
                ),
            )

    def create_attempt(
        self,
        *,
        identity: ASRJobIdentity,
        confirmation_id: str,
        profile_id: int,
        credential_id: int | None,
        requested_language: str | None,
        audio_duration_seconds: float,
        purpose: str = "PAID_VERIFICATION",
        episode_id: int | None = None,
        initial_stage: str = "TRANSCRIBE",
        now: datetime | None = None,
    ) -> tuple[dict[str, Any], bool]:
        validate_confirmation_id(confirmation_id)
        if purpose not in {"PAID_VERIFICATION", "EPISODE_TRANSCRIPTION"}:
            raise ASRRunStoreError("unsupported ASR run purpose")
        if purpose == "EPISODE_TRANSCRIPTION" and episode_id is None:
            raise ASRRunStoreError("episode transcription requires episode_id")
        if purpose == "PAID_VERIFICATION" and episode_id is not None:
            raise ASRRunStoreError("paid verification cannot target an episode")
        timestamp = _iso(now or _utc_now())
        task_identity = identity.job_id
        if episode_id is not None:
            task_identity = hashlib.sha256(
                f"{purpose}:{episode_id}:{identity.job_id}".encode()
            ).hexdigest()
        # 64-char `[A-Za-z0-9_]` ID (no ':') so native URL/regex allowlists accept it
        # without percent-encoding mismatch; legacy `asr:...` rows remain readable.
        processing_job_id = f"asr_{task_identity[:60]}"
        job_kind = (
            "ASR_EPISODE_TRANSCRIPTION"
            if purpose == "EPISODE_TRANSCRIPTION"
            else "ASR_PAID_VERIFICATION"
        )
        command_json = json.dumps(
            {
                "job_identity": identity.model_dump(),
                "purpose": purpose,
                "episode_id": episode_id,
            },
            ensure_ascii=False,
            separators=(",", ":"),
            sort_keys=True,
        )
        connection = self.database.connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            existing = connection.execute(
                "SELECT * FROM asr_runs WHERE confirmation_id=?", (confirmation_id,)
            ).fetchone()
            if existing is not None:
                connection.commit()
                return _public_run(existing), False
            legacy_job = connection.execute(
                "SELECT id, status FROM processing_jobs WHERE asr_job_identity=?",
                (task_identity,),
            ).fetchone()
            if (
                legacy_job is not None
                and str(legacy_job["id"]).startswith("asr:")
                and str(legacy_job["status"]) not in {"PENDING", "RUNNING"}
            ):
                connection.execute(
                    "UPDATE processing_jobs SET asr_job_identity=NULL WHERE id=?",
                    (str(legacy_job["id"]),),
                )
            connection.execute(
                """
                INSERT OR IGNORE INTO processing_jobs(
                    id, user_id, episode_id, kind, status, command_json, created_at, stage,
                    attempt, max_attempts, priority, available_at, input_fingerprint,
                    updated_at, asr_job_identity
                ) VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?,
                          0, 1, 100, ?, ?, ?, ?)
                """,
                (
                    processing_job_id,
                    current_user_id(),
                    episode_id,
                    job_kind,
                    command_json,
                    timestamp,
                    initial_stage,
                    timestamp,
                    identity.job_id,
                    timestamp,
                    task_identity,
                ),
            )
            job = connection.execute(
                "SELECT id FROM processing_jobs WHERE asr_job_identity=?",
                (task_identity,),
            ).fetchone()
            if job is None:
                by_pk = connection.execute(
                    "SELECT id, status FROM processing_jobs WHERE id=?",
                    (processing_job_id,),
                ).fetchone()
                if by_pk is not None:
                    if str(by_pk["status"]) not in {"PENDING", "RUNNING"}:
                        connection.execute(
                            """
                            UPDATE processing_jobs
                            SET asr_job_identity=?, user_id=?, command_json=?,
                                input_fingerprint=?, updated_at=?
                            WHERE id=?
                            """,
                            (
                                task_identity,
                                current_user_id(),
                                command_json,
                                identity.job_id,
                                timestamp,
                                processing_job_id,
                            ),
                        )
                    job = by_pk
            if job is None:
                raise ASRRunStoreError("Could not create the ASR task identity")
            processing_job_id = str(job["id"])
            attempt = int(
                connection.execute(
                    "SELECT COALESCE(MAX(attempt), 0) + 1 FROM asr_runs WHERE processing_job_id=?",
                    (processing_job_id,),
                ).fetchone()[0]
            )
            run_id = uuid.uuid4().hex
            connection.execute(
                """
                INSERT INTO asr_runs(
                    id, processing_job_id, attempt, confirmation_id, purpose,
                    provider_profile_id, credential_id, provider_type, model,
                    audio_sha256, config_sha256, status, requested_language,
                    audio_duration_seconds, created_at, episode_id
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                          'PENDING', ?, ?, ?, ?)
                """,
                (
                    run_id,
                    processing_job_id,
                    attempt,
                    confirmation_id,
                    purpose,
                    profile_id,
                    credential_id,
                    identity.provider,
                    identity.model,
                    identity.audio_sha256,
                    identity.config_sha256,
                    requested_language,
                    audio_duration_seconds,
                    timestamp,
                    episode_id,
                ),
            )
            connection.execute(
                """
                UPDATE processing_jobs
                SET status='PENDING', stage=?, attempt=?, max_attempts=?, started_at=NULL,
                    finished_at=NULL, error_message=NULL, updated_at=?
                WHERE id=?
                """,
                (initial_stage, attempt, attempt, timestamp, processing_job_id),
            )
            row = connection.execute("SELECT * FROM asr_runs WHERE id=?", (run_id,)).fetchone()
            assert row is not None
            connection.commit()
            return _public_run(row), True
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def bind_prepared_audio(
        self,
        run_id: str,
        *,
        identity: ASRJobIdentity,
        audio_duration_seconds: float,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        timestamp = _iso(now or _utc_now())
        connection = self.database.connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            run = connection.execute("SELECT * FROM asr_runs WHERE id=?", (run_id,)).fetchone()
            if run is None:
                raise ASRRunNotFound("ASR run not found")
            purpose = str(run["purpose"])
            episode_id = int(run["episode_id"]) if run["episode_id"] is not None else None
            processing_job_id = str(run["processing_job_id"])
            task_identity = (
                hashlib.sha256(f"{purpose}:{episode_id}:{identity.job_id}".encode()).hexdigest()
                if episode_id is not None
                else identity.job_id
            )
            command_json = json.dumps(
                {
                    "job_identity": identity.model_dump(),
                    "purpose": purpose,
                    "episode_id": episode_id,
                },
                ensure_ascii=False,
                separators=(",", ":"),
                sort_keys=True,
            )
            connection.execute(
                """
                UPDATE asr_runs
                SET audio_sha256=?, config_sha256=?, audio_duration_seconds=?
                WHERE id=?
                """,
                (
                    identity.audio_sha256,
                    identity.config_sha256,
                    audio_duration_seconds,
                    run_id,
                ),
            )
            conflict = connection.execute(
                "SELECT id, status FROM processing_jobs WHERE asr_job_identity=? AND id<>?",
                (task_identity, processing_job_id),
            ).fetchone()
            if conflict is not None and str(conflict["status"]) not in {"PENDING", "RUNNING"}:
                connection.execute(
                    "UPDATE processing_jobs SET asr_job_identity=NULL WHERE id=?",
                    (str(conflict["id"]),),
                )
                conflict = None
            if conflict is None:
                connection.execute(
                    """
                    UPDATE processing_jobs
                    SET stage='TRANSCRIBE', command_json=?, input_fingerprint=?,
                        asr_job_identity=?, updated_at=?
                    WHERE id=?
                    """,
                    (
                        command_json,
                        identity.job_id,
                        task_identity,
                        timestamp,
                        processing_job_id,
                    ),
                )
            else:
                connection.execute(
                    """
                    UPDATE processing_jobs
                    SET stage='TRANSCRIBE', command_json=?, input_fingerprint=?, updated_at=?
                    WHERE id=?
                    """,
                    (command_json, identity.job_id, timestamp, processing_job_id),
                )
            connection.commit()
            return self.get_run(run_id)
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def discard_unsubmitted_attempt(self, run_id: str) -> None:
        connection = self.database.connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            run = connection.execute(
                "SELECT processing_job_id FROM asr_runs WHERE id=?",
                (run_id,),
            ).fetchone()
            if run is None:
                connection.commit()
                return
            job_id = str(run["processing_job_id"])
            connection.execute("DELETE FROM asr_runs WHERE id=?", (run_id,))
            remaining = connection.execute(
                "SELECT COUNT(*) FROM asr_runs WHERE processing_job_id=?",
                (job_id,),
            ).fetchone()[0]
            if remaining == 0:
                connection.execute("DELETE FROM processing_jobs WHERE id=?", (job_id,))
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def find_succeeded_by_identity(
        self,
        identity: ASRJobIdentity,
        *,
        exclude_run_id: str | None = None,
    ) -> dict[str, Any] | None:
        with self.database.connect() as connection:
            row = connection.execute(
                """
                SELECT * FROM asr_runs
                WHERE status='SUCCEEDED'
                  AND audio_sha256=?
                  AND config_sha256=?
                  AND provider_type=?
                  AND model=?
                  AND episode_id IS NOT NULL
                  AND (? IS NULL OR id<>?)
                ORDER BY finished_at DESC, created_at DESC
                LIMIT 1
                """,
                (
                    identity.audio_sha256,
                    identity.config_sha256,
                    identity.provider,
                    identity.model,
                    exclude_run_id,
                    exclude_run_id,
                ),
            ).fetchone()
        return _public_run(row) if row is not None else None

    def mark_running(self, run_id: str, *, now: datetime | None = None) -> dict[str, Any]:
        timestamp = _iso(now or _utc_now())
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                UPDATE asr_runs SET status='RUNNING', started_at=?
                WHERE id=? AND status='PENDING'
                """,
                (timestamp, run_id),
            )
            if cursor.rowcount != 1:
                raise ASRRunStoreError("ASR run is not pending")
            connection.execute(
                """
                UPDATE processing_jobs
                SET status='RUNNING', started_at=?, updated_at=?
                WHERE id=(SELECT processing_job_id FROM asr_runs WHERE id=?)
                """,
                (timestamp, timestamp, run_id),
            )
        return self.get_run(run_id)

    def complete_success(
        self,
        run_id: str,
        *,
        detected_language: str | None,
        latency_ms: int,
        provider_request_id_sha256: str | None,
        provider_request_id_hint: str | None,
        capabilities: dict[str, bool],
        transcript_sha256: str,
        word_count: int,
        segment_count: int,
        speaker_count: int,
        network_request_performed: bool = True,
        audio_uploaded: bool = True,
        complete_job: bool = True,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        timestamp = _iso(now or _utc_now())
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                UPDATE asr_runs
                SET status='SUCCEEDED', request_outcome='accepted',
                    safe_to_failover=0, detected_language=?, latency_ms=?,
                    network_request_performed=?, audio_uploaded=?,
                    provider_request_id_sha256=?, provider_request_id_hint=?,
                    capabilities_json=?, transcript_sha256=?, word_count=?,
                    segment_count=?, speaker_count=?, finished_at=?, error_message=NULL
                WHERE id=? AND status='RUNNING'
                """,
                (
                    detected_language,
                    latency_ms,
                    int(network_request_performed),
                    int(audio_uploaded),
                    provider_request_id_sha256,
                    provider_request_id_hint,
                    json.dumps(capabilities, separators=(",", ":"), sort_keys=True),
                    transcript_sha256,
                    word_count,
                    segment_count,
                    speaker_count,
                    timestamp,
                    run_id,
                ),
            )
            if cursor.rowcount != 1:
                raise ASRRunStoreError("ASR run is not running")
            if complete_job:
                connection.execute(
                    """
                    UPDATE processing_jobs
                    SET status='SUCCEEDED', finished_at=?, error_message=NULL, updated_at=?
                    WHERE id=(SELECT processing_job_id FROM asr_runs WHERE id=?)
                    """,
                    (timestamp, timestamp, run_id),
                )
        return self.get_run(run_id)

    def complete_failure(
        self,
        run_id: str,
        *,
        request_outcome: str,
        error_category: str,
        safe_to_failover: bool,
        latency_ms: int,
        error_message: str,
        network_request_performed: bool | None = None,
        audio_uploaded: bool | None = None,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        timestamp = _iso(now or _utc_now())
        stopped = request_outcome in {"accepted", "unknown"}
        status = "STOPPED" if stopped else "FAILED"
        network_performed = (
            request_outcome != "not_submitted"
            if network_request_performed is None
            else network_request_performed
        )
        uploaded = network_performed if audio_uploaded is None else audio_uploaded
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                UPDATE asr_runs
                SET status=?, request_outcome=?, error_category=?, safe_to_failover=?,
                    latency_ms=?, network_request_performed=?, audio_uploaded=?,
                    finished_at=?, error_message=?
                WHERE id=? AND status='RUNNING'
                """,
                (
                    status,
                    request_outcome,
                    error_category,
                    int(safe_to_failover),
                    latency_ms,
                    int(network_performed),
                    int(uploaded),
                    timestamp,
                    error_message,
                    run_id,
                ),
            )
            if cursor.rowcount != 1:
                raise ASRRunStoreError("ASR run is not running")
            connection.execute(
                """
                UPDATE processing_jobs
                SET status='FAILED', finished_at=?, error_message=?, updated_at=?
                WHERE id=(SELECT processing_job_id FROM asr_runs WHERE id=?)
                """,
                (timestamp, error_message, timestamp, run_id),
            )
        return self.get_run(run_id)

    def complete_processing_job(
        self,
        run_id: str,
        *,
        succeeded: bool,
        error_message: str | None = None,
        now: datetime | None = None,
    ) -> None:
        timestamp = _iso(now or _utc_now())
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                UPDATE processing_jobs
                SET status=?, finished_at=?, error_message=?, updated_at=?
                WHERE id=(SELECT processing_job_id FROM asr_runs WHERE id=?)
                  AND status='RUNNING'
                """,
                (
                    "SUCCEEDED" if succeeded else "FAILED",
                    timestamp,
                    None if succeeded else (error_message or "Post-processing failed"),
                    timestamp,
                    run_id,
                ),
            )
            if cursor.rowcount != 1:
                raise ASRRunStoreError("ASR processing job is not running")
