from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from podcast_news_lab.db import Database, now_iso


@dataclass(frozen=True)
class PublicFeedSource:
    id: int
    source_url: str
    resolved_feed_url: str | None
    podcast_id: int | None
    enabled: bool
    status: str
    etag: str | None
    last_modified: str | None
    last_http_status: int | None
    not_modified_count: int
    last_checked_at: str | None
    last_success_at: str | None
    next_check_at: str | None
    lease_owner: str | None
    lease_expires_at: str | None
    consecutive_failures: int
    error_message: str | None
    created_at: str
    updated_at: str


class SQLitePublicFeedStore:
    """Persist public feed identity, validators, schedule, and lease state."""

    def __init__(self, database: Database) -> None:
        self.database = database

    @staticmethod
    def _source(row: object) -> PublicFeedSource:
        values = dict(row)  # type: ignore[arg-type]
        return PublicFeedSource(
            id=int(values["id"]),
            source_url=str(values["source_url"]),
            resolved_feed_url=(
                str(values["resolved_feed_url"])
                if values["resolved_feed_url"] is not None
                else None
            ),
            podcast_id=(
                int(values["podcast_id"]) if values["podcast_id"] is not None else None
            ),
            enabled=bool(values["enabled"]),
            status=str(values["status"]),
            etag=str(values["etag"]) if values["etag"] is not None else None,
            last_modified=(
                str(values["last_modified"])
                if values["last_modified"] is not None
                else None
            ),
            last_http_status=(
                int(values["last_http_status"])
                if values["last_http_status"] is not None
                else None
            ),
            not_modified_count=int(values["not_modified_count"]),
            last_checked_at=(
                str(values["last_checked_at"])
                if values["last_checked_at"] is not None
                else None
            ),
            last_success_at=(
                str(values["last_success_at"])
                if values["last_success_at"] is not None
                else None
            ),
            next_check_at=(
                str(values["next_check_at"])
                if values["next_check_at"] is not None
                else None
            ),
            lease_owner=(
                str(values["lease_owner"])
                if values["lease_owner"] is not None
                else None
            ),
            lease_expires_at=(
                str(values["lease_expires_at"])
                if values["lease_expires_at"] is not None
                else None
            ),
            consecutive_failures=int(values["consecutive_failures"]),
            error_message=(
                str(values["error_message"])
                if values["error_message"] is not None
                else None
            ),
            created_at=str(values["created_at"]),
            updated_at=str(values["updated_at"]),
        )

    def register(self, source_url: str) -> PublicFeedSource:
        timestamp = now_iso()
        normalized = source_url.strip()
        if not normalized:
            raise ValueError("feed source URL is required")
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO feed_sync_states(
                    source_url, status, created_at, updated_at
                ) VALUES (?, 'IDLE', ?, ?)
                ON CONFLICT(source_url) DO UPDATE SET updated_at=excluded.updated_at
                """,
                (normalized, timestamp, timestamp),
            )
            row = connection.execute(
                "SELECT * FROM feed_sync_states WHERE source_url=?", (normalized,)
            ).fetchone()
        assert row is not None
        return self._source(row)

    def get(self, source_id: int) -> PublicFeedSource | None:
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT * FROM feed_sync_states WHERE id=?", (source_id,)
            ).fetchone()
        return self._source(row) if row is not None else None

    def list(self, *, limit: int = 100) -> tuple[PublicFeedSource, ...]:
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT * FROM feed_sync_states
                ORDER BY enabled DESC, COALESCE(next_check_at, created_at), id
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return tuple(self._source(row) for row in rows)

    def due_source_ids(self, *, limit: int) -> tuple[int, ...]:
        timestamp = now_iso()
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT id
                FROM feed_sync_states
                WHERE enabled=1
                  AND (
                    status!='RUNNING'
                    OR lease_expires_at IS NULL
                    OR lease_expires_at<=?
                  )
                  AND (next_check_at IS NULL OR next_check_at<=?)
                ORDER BY COALESCE(next_check_at, created_at), id
                LIMIT ?
                """,
                (timestamp, timestamp, limit),
            ).fetchall()
        return tuple(int(row["id"]) for row in rows)

    def set_enabled(self, source_id: int, *, enabled: bool) -> PublicFeedSource:
        timestamp = now_iso()
        with self.database.transaction() as connection:
            updated = connection.execute(
                """
                UPDATE feed_sync_states
                SET enabled=?, status=CASE WHEN ? THEN status ELSE 'IDLE' END,
                    lease_owner=CASE WHEN ? THEN lease_owner ELSE NULL END,
                    lease_expires_at=CASE WHEN ? THEN lease_expires_at ELSE NULL END,
                    updated_at=?
                WHERE id=?
                """,
                (int(enabled), int(enabled), int(enabled), int(enabled), timestamp, source_id),
            )
            if updated.rowcount != 1:
                raise ValueError(f"public feed source not found: {source_id}")
            row = connection.execute(
                "SELECT * FROM feed_sync_states WHERE id=?", (source_id,)
            ).fetchone()
        assert row is not None
        return self._source(row)

    def claim(
        self,
        source_id: int,
        *,
        lease_owner: str,
        lease_seconds: int,
        force: bool = False,
    ) -> PublicFeedSource | None:
        timestamp = datetime.now(UTC)
        with self.database.transaction() as connection:
            row = connection.execute(
                "SELECT * FROM feed_sync_states WHERE id=?", (source_id,)
            ).fetchone()
            if row is None or not bool(row["enabled"]):
                return None
            lease_active = (
                str(row["status"]) == "RUNNING"
                and row["lease_expires_at"] is not None
                and datetime.fromisoformat(str(row["lease_expires_at"])) > timestamp
            )
            if lease_active:
                return None
            next_check = (
                datetime.fromisoformat(str(row["next_check_at"]))
                if row["next_check_at"] is not None
                else None
            )
            if not force and next_check is not None and next_check > timestamp:
                return None
            connection.execute(
                """
                UPDATE feed_sync_states
                SET status='RUNNING', lease_owner=?, lease_expires_at=?,
                    error_message=NULL, updated_at=?
                WHERE id=?
                """,
                (
                    lease_owner,
                    (timestamp + timedelta(seconds=lease_seconds)).isoformat(),
                    timestamp.isoformat(),
                    source_id,
                ),
            )
            claimed = connection.execute(
                "SELECT * FROM feed_sync_states WHERE id=?", (source_id,)
            ).fetchone()
        assert claimed is not None
        return self._source(claimed)

    def fail(
        self,
        source_id: int,
        error: str,
        *,
        retry_delay_seconds: int,
        http_status: int | None = None,
    ) -> PublicFeedSource:
        timestamp = datetime.now(UTC)
        with self.database.transaction() as connection:
            updated = connection.execute(
                """
                UPDATE feed_sync_states
                SET status='RETRY_WAIT', last_http_status=?, last_checked_at=?,
                    next_check_at=?, lease_owner=NULL, lease_expires_at=NULL,
                    consecutive_failures=consecutive_failures+1,
                    error_message=?, updated_at=?
                WHERE id=?
                """,
                (
                    http_status,
                    timestamp.isoformat(),
                    (timestamp + timedelta(seconds=retry_delay_seconds)).isoformat(),
                    error[:1000],
                    timestamp.isoformat(),
                    source_id,
                ),
            )
            if updated.rowcount != 1:
                raise ValueError(f"public feed source not found: {source_id}")
            row = connection.execute(
                "SELECT * FROM feed_sync_states WHERE id=?", (source_id,)
            ).fetchone()
        assert row is not None
        return self._source(row)

    def complete(
        self,
        source_id: int,
        *,
        resolved_feed_url: str,
        podcast_id: int,
        refresh_interval_seconds: int,
        etag: str | None,
        last_modified: str | None,
        http_status: int,
        not_modified: bool,
    ) -> PublicFeedSource:
        timestamp = datetime.now(UTC)
        with self.database.transaction() as connection:
            updated = connection.execute(
                """
                UPDATE feed_sync_states
                SET resolved_feed_url=?, podcast_id=?, status='SUCCEEDED',
                    etag=?, last_modified=?, last_http_status=?,
                    not_modified_count=not_modified_count+?,
                    last_checked_at=?, last_success_at=?, next_check_at=?,
                    lease_owner=NULL, lease_expires_at=NULL,
                    consecutive_failures=0, error_message=NULL, updated_at=?
                WHERE id=?
                """,
                (
                    resolved_feed_url,
                    podcast_id,
                    etag,
                    last_modified,
                    http_status,
                    int(not_modified),
                    timestamp.isoformat(),
                    timestamp.isoformat(),
                    (timestamp + timedelta(seconds=refresh_interval_seconds)).isoformat(),
                    timestamp.isoformat(),
                    source_id,
                ),
            )
            if updated.rowcount != 1:
                raise ValueError(f"public feed source not found: {source_id}")
            row = connection.execute(
                "SELECT * FROM feed_sync_states WHERE id=?", (source_id,)
            ).fetchone()
        assert row is not None
        return self._source(row)
