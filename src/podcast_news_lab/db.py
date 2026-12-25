from __future__ import annotations

import contextlib
import contextvars
import json
import os
import sqlite3
import uuid
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, current_user_id
from podcast_news_lab.accounts.visibility import grant_private, make_public
from podcast_news_lab.schemas import EpisodeRecord, PodcastRecord, TranscriptSegment

_PATH_WRITE_EPOCHS: dict[Path, int] = {}


def _bump_path_epoch(resolved_path: Path) -> None:
    _PATH_WRITE_EPOCHS[resolved_path] = _PATH_WRITE_EPOCHS.get(resolved_path, 0) + 1


def _stat_signature(path: Path) -> tuple[int, int]:
    try:
        st = os.stat(path)
    except OSError:
        return (0, 0)
    return (st.st_mtime_ns, st.st_size)


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


class _ContextClosingConnection(sqlite3.Connection):
    """Preserve sqlite transactions while closing context-managed handles."""

    _on_commit: Callable[[], None] | None = None

    def __exit__(self, exc_type: object, exc_value: object, traceback: object) -> bool:
        committed = exc_type is None and self.in_transaction
        try:
            return bool(super().__exit__(exc_type, exc_value, traceback))
        finally:
            if committed and self._on_commit is not None:
                self._on_commit()
            self.close()


class _BorrowedConnection:
    """Reuse an active read-session handle across nested connect() blocks."""

    def __init__(
        self,
        connection: sqlite3.Connection,
        on_commit: Callable[[], None] | None = None,
    ) -> None:
        self._connection = connection
        self._on_commit = on_commit

    def __enter__(self) -> sqlite3.Connection:
        return self._connection

    def __exit__(self, exc_type: object, exc_value: object, traceback: object) -> bool:
        if self._connection.in_transaction:
            committed = exc_type is None
            result = bool(
                sqlite3.Connection.__exit__(self._connection, exc_type, exc_value, traceback)
            )
            if committed and self._on_commit is not None:
                self._on_commit()
            return result
        return False

    def close(self) -> None:
        return None

    def __getattr__(self, name: str) -> Any:
        return getattr(self._connection, name)


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._resolved_path = self.path.resolve()
        self._wal_path = Path(f"{self._resolved_path}-wal")
        self._wal_initialized = False
        self._indexes_initialized = False
        self._read_connection: contextvars.ContextVar[sqlite3.Connection | None] = (
            contextvars.ContextVar(f"database_read_connection_{id(self)}", default=None)
        )

    def _mark_write(self) -> None:
        _bump_path_epoch(self._resolved_path)

    def state_watermark(self) -> tuple[str, int, tuple[int, int], tuple[int, int]]:
        """Cheap monotonic + filesystem watermark for read-model cache invalidation."""
        return (
            str(self._resolved_path),
            _PATH_WRITE_EPOCHS.get(self._resolved_path, 0),
            _stat_signature(self._resolved_path),
            _stat_signature(self._wal_path),
        )

    def _open_connection(self) -> sqlite3.Connection:
        connection = sqlite3.connect(
            self.path,
            timeout=30,
            factory=_ContextClosingConnection,
        )
        connection._on_commit = self._mark_write  # type: ignore[attr-defined]
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 30000")
        if not self._wal_initialized:
            with contextlib.suppress(sqlite3.OperationalError):
                connection.execute("PRAGMA journal_mode = WAL")
            self._wal_initialized = True
        if not self._indexes_initialized:
            self._indexes_initialized = True
            with contextlib.suppress(sqlite3.OperationalError):
                if connection.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='episodes'"
                ).fetchone():
                    connection.execute(
                        "CREATE INDEX IF NOT EXISTS idx_episodes_podcast_published "
                        "ON episodes(podcast_id, published_at DESC, id DESC)"
                    )
        return connection

    def connect(self) -> sqlite3.Connection:
        shared = self._read_connection.get()
        if shared is not None:
            return _BorrowedConnection(shared, self._mark_write)  # type: ignore[return-value]
        return self._open_connection()

    @contextmanager
    def read_session(self) -> Iterator[sqlite3.Connection]:
        existing = self._read_connection.get()
        if existing is not None:
            yield existing
            return
        connection = self._open_connection()
        token = self._read_connection.set(connection)
        try:
            yield connection
        finally:
            self._read_connection.reset(token)
            connection.close()

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        connection = self._open_connection()
        try:
            with connection:
                yield connection
            self._mark_write()
        finally:
            connection.close()

    def migrate(self) -> list[str]:
        migrations_dir = Path(__file__).resolve().parents[2] / "migrations"
        applied: list[str] = []
        with self.transaction() as connection:
            connection.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations "
                "(version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)"
            )
            existing = {
                row[0] for row in connection.execute("SELECT version FROM schema_migrations")
            }
            for migration in sorted(migrations_dir.glob("*.sql")):
                if migration.name in existing:
                    continue
                connection.executescript(migration.read_text(encoding="utf-8"))
                connection.execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
                    (migration.name, now_iso()),
                )
                applied.append(migration.name)
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_episodes_podcast_published "
                "ON episodes(podcast_id, published_at DESC, id DESC)"
            )
            self._indexes_initialized = True
        return applied

    def upsert_podcast(self, podcast: PodcastRecord, *, partial_metadata: bool = False) -> int:
        with self.transaction() as connection:
            connection.execute(
                """
                INSERT INTO podcasts(
                    apple_collection_id, title, author, description, image_url,
                    feed_url, resolved_at, raw_lookup_json, language
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(feed_url) DO UPDATE SET
                    apple_collection_id=excluded.apple_collection_id,
                    title=excluded.title,
                    author=excluded.author,
                    description=CASE WHEN ?
                        THEN COALESCE(excluded.description, podcasts.description)
                        ELSE excluded.description END,
                    image_url=CASE WHEN ? THEN COALESCE(excluded.image_url, podcasts.image_url)
                        ELSE excluded.image_url END,
                    resolved_at=excluded.resolved_at,
                    raw_lookup_json=excluded.raw_lookup_json,
                    language=COALESCE(excluded.language, podcasts.language)
                """,
                (
                    podcast.apple_collection_id,
                    podcast.title,
                    podcast.author,
                    podcast.description,
                    podcast.image_url,
                    podcast.feed_url,
                    podcast.resolved_at.isoformat(),
                    podcast.raw_lookup_json,
                    podcast.language,
                    partial_metadata,
                    partial_metadata,
                ),
            )
            row = connection.execute(
                "SELECT id FROM podcasts WHERE feed_url = ?", (podcast.feed_url,)
            ).fetchone()
            assert row is not None
            return int(row["id"])

    def initialize_podcast_state(self, podcast_id: int, *, following: bool) -> None:
        """Create an initial explicit state without overwriting a user's choices."""
        with self.transaction() as connection:
            connection.execute(
                """
                INSERT INTO user_podcast_state(
                    user_id, podcast_id, starred, notifications_enabled, following, updated_at
                ) VALUES (?, ?, 0, 0, ?, ?)
                ON CONFLICT(user_id, podcast_id) DO NOTHING
                """,
                (current_user_id(), podcast_id, following, now_iso()),
            )

    def upsert_episodes(
        self,
        podcast_id: int,
        episodes: Sequence[EpisodeRecord],
        *,
        corpus_slug: str = "library",
        discovery_source: str = "rss",
        processing_policy: str = "on_demand",
        description_is_partial: bool = False,
    ) -> list[int]:
        ids: list[int] = []
        timestamp = now_iso()
        actor = current_actor()
        with self.transaction() as connection:
            corpus = connection.execute(
                "SELECT id FROM search_corpora WHERE slug=? AND enabled=1",
                (corpus_slug,),
            ).fetchone()
            if corpus is None:
                raise ValueError(f"search corpus is unavailable: {corpus_slug}")
            corpus_id = int(corpus["id"])
            for episode in episodes:
                connection.execute(
                    """
                    INSERT INTO episodes(
                        podcast_id, guid, episode_key, title, published_at, description,
                        duration_seconds, enclosure_url, enclosure_type,
                        enclosure_declared_length, episode_url, explicit, rss_item_hash,
                        image_url, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(podcast_id, episode_key) DO UPDATE SET
                        guid=excluded.guid,
                        title=excluded.title,
                        published_at=excluded.published_at,
                        description=CASE WHEN ? AND COALESCE(episodes.description, '') <> ''
                            THEN episodes.description ELSE excluded.description END,
                        duration_seconds=excluded.duration_seconds,
                        enclosure_url=excluded.enclosure_url,
                        enclosure_type=excluded.enclosure_type,
                        enclosure_declared_length=excluded.enclosure_declared_length,
                        episode_url=excluded.episode_url,
                        explicit=excluded.explicit,
                        rss_item_hash=excluded.rss_item_hash,
                        image_url=COALESCE(excluded.image_url, episodes.image_url),
                        updated_at=excluded.updated_at
                    """,
                    (
                        podcast_id,
                        episode.guid,
                        episode.episode_key,
                        episode.title,
                        episode.published_at.isoformat(),
                        episode.description,
                        episode.duration_seconds,
                        episode.enclosure_url,
                        episode.enclosure_type,
                        episode.enclosure_declared_length,
                        episode.episode_url,
                        episode.explicit,
                        episode.rss_item_hash,
                        episode.image_url,
                        timestamp,
                        timestamp,
                        description_is_partial,
                    ),
                )
                row = connection.execute(
                    "SELECT id FROM episodes WHERE podcast_id=? AND episode_key=?",
                    (podcast_id, episode.episode_key),
                ).fetchone()
                assert row is not None
                episode_id = int(row["id"])
                existing_membership = connection.execute(
                    """
                    SELECT 1 FROM corpus_episode_memberships
                    WHERE corpus_id=? AND episode_id=?
                    """,
                    (corpus_id, episode_id),
                ).fetchone()
                # Local single-user mode: a removal keeps the episode out of the library.
                # Hosted: the catalog is shared, so one user's removal never shrinks it.
                removed_from_library = (
                    connection.execute(
                        "SELECT in_library FROM user_episode_state "
                        "WHERE user_id=? AND episode_id=?",
                        (actor.user_id, episode_id),
                    ).fetchone()
                    if corpus_slug == "library" and not actor.hosted
                    else None
                )
                if not (
                    removed_from_library is not None
                    and not bool(removed_from_library["in_library"])
                ):
                    connection.execute(
                        """
                        INSERT INTO corpus_episode_memberships(
                            corpus_id, episode_id, discovery_source, processing_policy,
                            processing_status, added_at, last_seen_at
                        ) VALUES (?, ?, ?, ?, 'CATALOGED', ?, ?)
                        ON CONFLICT(corpus_id, episode_id) DO UPDATE SET
                            discovery_source=excluded.discovery_source,
                            processing_policy=excluded.processing_policy,
                            last_seen_at=excluded.last_seen_at
                        """,
                        (
                            corpus_id,
                            episode_id,
                            discovery_source,
                            processing_policy,
                            timestamp,
                            timestamp,
                        ),
                    )
                if (
                    corpus_slug == "library"
                    and existing_membership is None
                    and removed_from_library is None
                ):
                    # A newly cataloged episode lands in every follower's inbox and library;
                    # users who already have state for it keep their choices.
                    connection.execute(
                        """
                        INSERT OR IGNORE INTO user_episode_state(
                            user_id, episode_id, in_inbox, in_library, updated_at
                        )
                        SELECT user_id, ?, 1, 1, ?
                        FROM user_podcast_state
                        WHERE podcast_id=? AND following=1
                        """,
                        (episode_id, timestamp, podcast_id),
                    )
                ids.append(episode_id)
        return ids

    def upsert_episode_import_metadata(
        self,
        episode_id: int,
        *,
        source_type: str,
        source_url: str | None = None,
        request_url: str | None = None,
        visibility: str = "private",
        image_url: str | None = None,
        import_request_id: str | None = None,
        request_origin: str = "system",
        keywords: Sequence[str] = (),
        speakers: Sequence[str] = (),
    ) -> None:
        if request_origin not in {"unknown", "system", "user"}:
            raise ValueError(f"unsupported import request origin: {request_origin}")
        if request_origin == "user" and not import_request_id:
            raise ValueError("user import provenance requires an import request ID")
        timestamp = now_iso()
        actor = current_actor()
        with self.transaction() as connection:
            previous = connection.execute(
                "SELECT source_type FROM episode_import_metadata WHERE episode_id=?",
                (episode_id,),
            ).fetchone()
            already_private = (
                connection.execute(
                    "SELECT 1 FROM episode_private_access WHERE episode_id=? LIMIT 1",
                    (episode_id,),
                ).fetchone()
                is not None
            )
            in_public_catalog = (
                connection.execute(
                    """SELECT 1 FROM corpus_episode_memberships membership
                    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    WHERE membership.episode_id=? AND corpus.slug='public' LIMIT 1""",
                    (episode_id,),
                ).fetchone()
                is not None
            )
            others_use_it = (
                connection.execute(
                    "SELECT 1 FROM user_episode_state WHERE episode_id=? AND user_id<>? LIMIT 1",
                    (episode_id, actor.user_id),
                ).fetchone()
                is not None
            )
            connection.execute(
                """
                INSERT INTO episode_import_metadata(
                    episode_id, source_type, source_url, request_url, visibility, image_url,
                    import_request_id, request_origin,
                    keywords_json, speakers_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(episode_id) DO UPDATE SET
                    source_type=excluded.source_type,
                    source_url=excluded.source_url,
                    request_url=COALESCE(excluded.request_url, episode_import_metadata.request_url),
                    visibility=excluded.visibility,
                    image_url=COALESCE(excluded.image_url, episode_import_metadata.image_url),
                    import_request_id=COALESCE(
                        excluded.import_request_id,
                        episode_import_metadata.import_request_id
                    ),
                    request_origin=CASE
                        WHEN excluded.request_origin='user' THEN 'user'
                        WHEN episode_import_metadata.request_origin='user' THEN 'user'
                        WHEN excluded.request_origin='system' THEN 'system'
                        ELSE episode_import_metadata.request_origin
                    END,
                    keywords_json=excluded.keywords_json,
                    speakers_json=excluded.speakers_json,
                    updated_at=excluded.updated_at
                """,
                (
                    episode_id,
                    source_type,
                    source_url,
                    request_url,
                    visibility,
                    image_url,
                    import_request_id,
                    request_origin,
                    json.dumps(list(keywords), ensure_ascii=False),
                    json.dumps(list(speakers), ensure_ascii=False),
                    timestamp,
                    timestamp,
                ),
            )
            # Private means "only the importers": uploads always, explicit private imports
            # only when the episode is new to everyone else or already private. A private
            # import never hides content others already have; a public import publishes it.
            wants_private = source_type == "local_upload" or (
                request_origin == "user" and visibility == "private"
            )
            if wants_private and (
                already_private
                or (previous is None and not in_public_catalog and not others_use_it)
            ):
                grant_private(connection, episode_id, actor.user_id, timestamp)
            elif request_origin == "user" and visibility == "public":
                make_public(connection, episode_id)
            if actor.hosted and (request_origin == "user" or source_type == "local_upload"):
                # What a hosted user imports stays in their own library.
                connection.execute(
                    """
                    INSERT INTO user_episode_state(user_id, episode_id, in_library, updated_at)
                    VALUES (?, ?, 1, ?)
                    ON CONFLICT(user_id, episode_id) DO UPDATE SET in_library=1
                    """,
                    (actor.user_id, episode_id, timestamp),
                )

    def create_snapshot(
        self,
        podcast_id: int,
        episode_ids: Sequence[int],
        requested_count: int,
        available_count: int,
        run_id: str | None = None,
    ) -> tuple[str, int]:
        run_id = run_id or uuid.uuid4().hex
        with self.transaction() as connection:
            cursor = connection.execute(
                """
                INSERT INTO selection_snapshots(
                    run_id, podcast_id, requested_count, available_count,
                    selected_count, created_at
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    run_id,
                    podcast_id,
                    requested_count,
                    available_count,
                    len(episode_ids),
                    now_iso(),
                ),
            )
            snapshot_id = int(cursor.lastrowid)
            connection.executemany(
                """
                INSERT INTO selection_snapshot_items(snapshot_id, episode_id, position)
                VALUES (?, ?, ?)
                """,
                [
                    (snapshot_id, episode_id, position)
                    for position, episode_id in enumerate(episode_ids)
                ],
            )
        return run_id, snapshot_id

    def episode_rows(self, episode_ids: Sequence[int]) -> list[sqlite3.Row]:
        if not episode_ids:
            return []
        placeholders = ",".join("?" for _ in episode_ids)
        with self.connect() as connection:
            rows = connection.execute(
                f"SELECT * FROM episodes WHERE id IN ({placeholders})",  # noqa: S608
                tuple(episode_ids),
            ).fetchall()
        by_id = {int(row["id"]): row for row in rows}
        return [by_id[episode_id] for episode_id in episode_ids if episode_id in by_id]

    def latest_snapshot_rows(self, limit: int | None = None) -> list[sqlite3.Row]:
        query = """
            SELECT e.*, ssi.position, ss.run_id, ss.id AS snapshot_id
            FROM selection_snapshots ss
            JOIN selection_snapshot_items ssi ON ssi.snapshot_id = ss.id
            JOIN episodes e ON e.id = ssi.episode_id
            WHERE ss.id = (SELECT MAX(id) FROM selection_snapshots)
            ORDER BY ssi.position
        """
        params: tuple[Any, ...] = ()
        if limit is not None:
            query += " LIMIT ?"
            params = (limit,)
        with self.connect() as connection:
            return connection.execute(query, params).fetchall()

    def upsert_artifact(
        self,
        episode_id: int,
        kind: str,
        path: Path,
        status: str,
        sha256: str | None = None,
        size_bytes: int | None = None,
        model_or_tool_version: str | None = None,
        error_message: str | None = None,
    ) -> None:
        with self.transaction() as connection:
            connection.execute(
                """
                INSERT INTO artifacts(
                    episode_id, kind, path, sha256, size_bytes, status,
                    model_or_tool_version, created_at, error_message
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(episode_id, kind) DO UPDATE SET
                    path=excluded.path,
                    sha256=excluded.sha256,
                    size_bytes=excluded.size_bytes,
                    status=excluded.status,
                    model_or_tool_version=excluded.model_or_tool_version,
                    created_at=excluded.created_at,
                    error_message=excluded.error_message
                """,
                (
                    episode_id,
                    kind,
                    str(path),
                    sha256,
                    size_bytes,
                    status,
                    model_or_tool_version,
                    now_iso(),
                    error_message,
                ),
            )

    def artifact(self, episode_id: int, kind: str) -> sqlite3.Row | None:
        with self.connect() as connection:
            return connection.execute(
                "SELECT * FROM artifacts WHERE episode_id=? AND kind=?",
                (episode_id, kind),
            ).fetchone()

    def pending_transcription_rows(
        self,
        failed_only: bool = False,
        episode_ids: Sequence[int] | None = None,
        force: bool = False,
    ) -> list[sqlite3.Row]:
        clauses = ["audio.status='succeeded'"]
        params: list[Any] = []
        if force:
            pass
        elif failed_only:
            clauses.append("raw.status='failed'")
        else:
            clauses.append("(raw.id IS NULL OR raw.status != 'succeeded')")
        if episode_ids:
            placeholders = ",".join("?" for _ in episode_ids)
            clauses.append(f"e.id IN ({placeholders})")
            params.extend(episode_ids)
        query = f"""
            SELECT e.*, audio.path AS audio_path, audio.sha256 AS audio_sha256
            FROM episodes e
            JOIN artifacts audio ON audio.episode_id=e.id AND audio.kind='audio'
            LEFT JOIN artifacts raw ON raw.episode_id=e.id AND raw.kind='transcript_raw'
            WHERE {" AND ".join(clauses)}
            ORDER BY e.published_at DESC
        """
        with self.connect() as connection:
            return connection.execute(query, tuple(params)).fetchall()

    def replace_segments(self, episode_id: int, segments: Sequence[TranscriptSegment]) -> None:
        with self.transaction() as connection:
            connection.execute("DELETE FROM segments WHERE episode_id=?", (episode_id,))
            connection.executemany(
                """
                INSERT INTO segments(
                    episode_id, start_seconds, end_seconds, speaker, text, confidence
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        episode_id,
                        segment.start_seconds,
                        segment.end_seconds,
                        segment.speaker,
                        segment.text,
                        segment.confidence,
                    )
                    for segment in segments
                ],
            )

    def status_counts(self) -> list[sqlite3.Row]:
        with self.connect() as connection:
            return connection.execute(
                """
                SELECT kind, status, COUNT(*) AS count
                FROM artifacts
                GROUP BY kind, status
                ORDER BY kind, status
                """
            ).fetchall()

    def begin_run(self, command: str, config: dict[str, Any]) -> str:
        run_id = uuid.uuid4().hex
        with self.transaction() as connection:
            connection.execute(
                """
                INSERT INTO runs(id, command, config_json, started_at, status)
                VALUES (?, ?, ?, ?, 'running')
                """,
                (run_id, command, json.dumps(config, ensure_ascii=False, default=str), now_iso()),
            )
        return run_id

    def finish_run(self, run_id: str, success: int, failure: int) -> None:
        with self.transaction() as connection:
            connection.execute(
                """
                UPDATE runs
                SET finished_at=?, status=?, success_count=?, failure_count=?
                WHERE id=?
                """,
                (
                    now_iso(),
                    "succeeded" if failure == 0 else "partial",
                    success,
                    failure,
                    run_id,
                ),
            )
