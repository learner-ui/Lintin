"""Application service for episode list projections and inbox actions."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from podcast_news_lab.accounts.actor import current_actor
from podcast_news_lab.accounts.visibility import visible_episode_sql
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.episodes.import_provenance import legacy_direct_import_sql


def _hosted_process_episode_sql(col: str, uid: int) -> str:
    processed = (
        f"(EXISTS (SELECT 1 FROM artifacts pc WHERE pc.episode_id={col} "
        "AND pc.kind IN ('transcript_corrected', 'transcript_corrected_ai') "
        "AND pc.status='succeeded') "
        f"OR EXISTS (SELECT 1 FROM transcript_chunks cc WHERE cc.episode_id={col} "
        "AND cc.source_layer='corrected') "
        f"OR EXISTS (SELECT 1 FROM ai_runs kr WHERE kr.episode_id={col} "
        "AND kr.task IN ('knowledge', 'knowledge.reduce') AND kr.status='SUCCEEDED'))"
    )
    unattributed_owner = (
        f"({uid}=1 AND NOT EXISTS (SELECT 1 FROM user_episode_processing_requests ar "
        f"WHERE ar.episode_id={col}) "
        f"AND NOT EXISTS (SELECT 1 FROM episode_private_access pa WHERE pa.episode_id={col}) "
        "AND NOT EXISTS (SELECT 1 FROM credit_transactions ac "
        "WHERE ac.action_type='transcribe_process' "
        f"AND ac.reference_id LIKE 'episode:'||({col})||':asr:%'))"
    )
    unlocked_or_paid = (
        f"(EXISTS (SELECT 1 FROM credit_transactions u_tx WHERE u_tx.user_id={uid} "
        "AND u_tx.action_type='read_unlock' "
        f"AND u_tx.reference_id='episode:'||({col})||':unlock') "
        f"OR EXISTS (SELECT 1 FROM credit_transactions p_tx WHERE p_tx.user_id={uid} "
        "AND p_tx.action_type='transcribe_process' "
        f"AND p_tx.reference_id LIKE 'episode:'||({col})||':asr:%' "
        "AND NOT EXISTS (SELECT 1 FROM credit_transactions r_tx "
        "WHERE r_tx.user_id=p_tx.user_id AND r_tx.action_type='manual_adjustment' "
        "AND r_tx.reference_id=p_tx.reference_id)) "
        f"OR {unattributed_owner})"
    )
    return (
        f"(EXISTS (SELECT 1 FROM user_episode_processing_requests request "
        f"WHERE request.episode_id={col} AND request.user_id={uid}) "
        f"OR ({processed} AND {unlocked_or_paid}))"
    )


class EpisodeListService:
    """Own episode list filtering and inbox persistence without HTTP concerns."""

    def __init__(
        self,
        database: Database,
        *,
        plain_text: Callable[[str | None], str],
        truncate_text: Callable[[str, int], str],
        youtube_video_id: Callable[[str], str | None],
        corrected_available: Callable[[int], bool] | None = None,
        corrected_file_exists: Callable[..., bool] | None = None,
        now: Callable[[], str] = now_iso,
    ) -> None:
        self.database = database
        self.plain_text = plain_text
        self.truncate_text = truncate_text
        self.youtube_video_id = youtube_video_id
        self.corrected_available = corrected_available
        self.corrected_file_exists = corrected_file_exists
        self.now = now

    def list(
        self,
        *,
        podcast_id: int | None = None,
        query: str = "",
        list_name: str | None = None,
        state: str = "all",
        sort: str = "newest",
        limit: int = 100,
        offset: int = 0,
        scope: str = "library",
    ) -> list[dict[str, Any]]:
        if scope == "catalog" and (podcast_id is None or state != "all" or list_name is not None):
            raise ValueError("Podcast catalog scope requires podcast_id and all-state listing")
        actor = current_actor()
        # Integer literals from the session (never request input) keep the positional
        # parameter order of this dynamically assembled query unchanged.
        uid = int(actor.user_id)
        library_default = int(actor.library_default)
        # Following is the opt-in for Updates: a followed show's episodes appear for its
        # followers even without a per-user library row, unless one was removed explicitly.
        listed_default = 1 if state == "updates" else library_default
        cleaned_query = query.strip()
        clauses: list[str] = []
        params: list[Any] = []
        if cleaned_query:
            like = f"%{cleaned_query}%"
            clauses.append("(e.title LIKE ? OR COALESCE(e.description, '') LIKE ?)")
            params.extend([like, like])
        clauses.append(visible_episode_sql("e.id", uid))
        if scope == "catalog":
            clauses.append(f"""EXISTS (
                SELECT 1 FROM corpus_episode_memberships membership
                JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                WHERE membership.episode_id=e.id AND (
                    corpus.slug='public' OR (
                        corpus.slug='library' AND ({int(actor.hosted)}=1 OR
                        COALESCE(us.in_library,1)=1)
                    )
                )
            )""")
        elif not actor.hosted and state != "queued" and (
            state in {"all", "unplayed"} or list_name is not None
        ):
            clauses.append(
                """EXISTS (
                    SELECT 1
                    FROM corpus_episode_memberships membership
                    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    WHERE membership.episode_id=e.id AND corpus.slug='library'
                )"""
            )
        # The explicit flag covers partitions whose historical projections do
        # not require a membership join, while preserving old fixture/data
        # behavior for rows that predate the membership projection.
        exempt_states = {"queued", "history", "process"} if actor.hosted else {"queued", "history"}
        if scope == "library" and state not in exempt_states:
            clauses.append(f"COALESCE(us.in_library, {listed_default})=1")
        if podcast_id is not None:
            clauses.append("e.podcast_id=?")
            params.append(podcast_id)
        if list_name is not None:
            clauses.append("us.list_name=?")
            params.append(list_name)
        if state == "inbox":
            clauses.extend(
                [
                    "COALESCE(podcast_state.following, 0)=1",
                    "COALESCE(us.in_inbox, 0)=1",
                    "COALESCE(us.completed, 0)=0",
                    "COALESCE(im.source_type, '')<>'local_upload'",
                ]
            )
        elif state == "updates":
            clauses.extend(
                [
                    "COALESCE(podcast_state.following, 0)=1",
                    "COALESCE(im.source_type, '')<>'local_upload'",
                ]
            )
        elif state == "starred":
            clauses.extend(
                [
                    "COALESCE(us.starred, 0)=1",
                    "COALESCE(im.source_type, '')<>'local_upload'",
                ]
            )
        elif state in {"completed", "read"}:
            clauses.extend(
                [
                    "COALESCE(us.is_read, 0)=1"
                    if state == "read"
                    else "COALESCE(us.completed, 0)=1",
                    "COALESCE(im.source_type, '')<>'local_upload'",
                ]
            )
        elif state == "process":
            process_predicate = (
                _hosted_process_episode_sql("e.id", uid)
                if actor.hosted
                else (
                    "EXISTS (SELECT 1 FROM user_episode_processing_requests request "
                    f"WHERE request.episode_id=e.id AND request.user_id={uid})"
                )
            )
            clauses.extend(
                [
                    process_predicate,
                    "COALESCE(im.source_type, '')<>'local_upload'",
                ]
            )
        elif state == "history":
            clauses.extend(
                [
                    "us.last_played_at IS NOT NULL",
                    "COALESCE(im.source_type, '')<>'local_upload'",
                ]
            )
        elif state == "imports":
            clauses.extend(
                [
                    "im.source_type<>'local_upload'",
                    "im.request_url IS NOT NULL",
                    "trim(im.request_url)<>''",
                ]
            )
            # New imports must carry an explicit user request origin.  The
            # direct-link fallback keeps old, concrete episode/video imports
            # visible while hiding ambiguous historical feed/channel batches.
            clauses.append(
                "((COALESCE(im.request_origin, 'unknown')='user' AND "
                "im.import_request_id IS NOT NULL AND "
                "EXISTS ("
                "SELECT 1 FROM processing_jobs import_job "
                "WHERE import_job.kind='IMPORT_PODCAST' "
                "AND import_job.status='SUCCEEDED' "
                "AND instr(import_job.command_json, im.import_request_id)>0"
                ")) OR "
                "(COALESCE(im.request_origin, 'unknown')='unknown' AND "
                f"{legacy_direct_import_sql()}))"
            )
        elif state == "uploads":
            clauses.append("im.source_type='local_upload'")
        elif state == "queued":
            clauses.append("COALESCE(us.queued, 0)=1")
        elif state == "unplayed":
            clauses.append("COALESCE(us.play_position_seconds, 0)=0")

        order = {
            "newest": "e.published_at DESC",
            "oldest": "e.published_at ASC",
            "title": "e.title COLLATE NOCASE ASC",
        }[sort]
        if state == "queued":
            order = "COALESCE(us.queue_position, 9223372036854775807) ASC, us.updated_at ASC"
        elif state == "process":
            order = (
                "COALESCE("
                "(SELECT MAX(requested_at) FROM user_episode_processing_requests request "
                f"WHERE request.episode_id=e.id AND request.user_id={uid}), "
                "(SELECT MAX(created_at) FROM credit_transactions tx "
                f"WHERE tx.user_id={uid} "
                "AND tx.action_type IN ('read_unlock', 'transcribe_process') "
                "AND (tx.reference_id='episode:'||e.id||':unlock' "
                "OR tx.reference_id LIKE 'episode:'||e.id||':asr:%'))"
                ") DESC, e.published_at DESC"
                if actor.hosted
                else (
                    "(SELECT MAX(requested_at) FROM user_episode_processing_requests request "
                    f"WHERE request.episode_id=e.id AND request.user_id={uid}) DESC, "
                    "e.published_at DESC"
                )
            )
        elif state == "history":
            order = "us.last_played_at DESC, e.published_at DESC"
        elif state in {"imports", "uploads"}:
            order = "im.created_at DESC, e.published_at DESC"

        if scope == "catalog":
            order += ", e.id ASC"

        needs_podcast_state = state in {"inbox", "updates"}
        needs_import_meta = state in {
            "inbox",
            "updates",
            "starred",
            "completed",
            "read",
            "process",
            "history",
            "imports",
            "uploads",
        }
        filter_joins = [
            f"LEFT JOIN user_episode_state us ON us.episode_id=e.id AND us.user_id={uid}"
        ]
        if needs_podcast_state:
            filter_joins.append(
                "LEFT JOIN user_podcast_state podcast_state "
                f"ON podcast_state.podcast_id=e.podcast_id AND podcast_state.user_id={uid}"
            )
        if needs_import_meta:
            filter_joins.append("LEFT JOIN episode_import_metadata im ON im.episode_id=e.id")

        params.extend([limit, offset])
        with self.database.connect() as connection:
            id_rows = connection.execute(
                f"""
                SELECT e.id
                FROM episodes e
                {" ".join(filter_joins)}
                WHERE {" AND ".join(clauses)}
                ORDER BY {order}
                LIMIT ? OFFSET ?
                """,  # noqa: S608 - session integers + parameterized inputs
                params,
            ).fetchall()
            matched_ids = [int(row["id"]) for row in id_rows]
            if not matched_ids:
                return []
            placeholders = ",".join("?" for _ in matched_ids)
            detail_rows = connection.execute(
                f"""
                SELECT e.id, e.podcast_id, e.title, e.published_at, e.description,
                       e.duration_seconds, p.title AS podcast_title,
                       p.image_url AS podcast_image_url, e.image_url AS episode_image_url,
                       COALESCE(us.starred, 0) AS starred,
                       COALESCE(us.completed, 0) AS completed,
                       COALESCE(us.is_read, 0) AS is_read,
                       (COALESCE(us.in_library, {library_default})=1
                         AND ({int(actor.hosted)}=1 OR EXISTS (
                           SELECT 1 FROM corpus_episode_memberships membership
                           JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                           WHERE membership.episode_id=e.id AND corpus.slug='library'
                       ))) AS in_library,
                       EXISTS (
                           SELECT 1 FROM ai_runs reading_run WHERE reading_run.episode_id=e.id
                           AND reading_run.task IN ('knowledge', 'knowledge.reduce')
                           AND reading_run.status='SUCCEEDED'
                       ) AS workspace_ready,
                       COALESCE(us.queued, 0) AS queued,
                       COALESCE(us.in_inbox, 0) AS in_inbox,
                       COALESCE(us.play_position_seconds, 0) AS play_position_seconds,
                       us.last_played_at AS last_played_at,
                       COALESCE(
                           (SELECT MAX(requested_at)
                            FROM user_episode_processing_requests request
                            WHERE request.episode_id=e.id AND request.user_id={uid}),
                           CASE WHEN {int(actor.hosted)}=1 THEN (
                               SELECT MAX(created_at) FROM credit_transactions tx
                               WHERE tx.user_id={uid}
                                 AND tx.action_type IN ('read_unlock', 'transcribe_process')
                                 AND (tx.reference_id='episode:'||e.id||':unlock'
                                      OR tx.reference_id LIKE 'episode:'||e.id||':asr:%')
                           ) ELSE NULL END
                       ) AS processed_at,
                       CASE WHEN a.id IS NULL THEN 'missing' ELSE a.status END AS audio_status,
                       CASE WHEN c.id IS NULL THEN 'missing' ELSE c.status END AS transcript_status,
                       c.path AS _corrected_path,
                       c.status AS _corrected_status,
                       cai.path AS _ai_corrected_path,
                       cai.status AS _ai_corrected_status,
                       im.source_type AS import_source_type,
                       im.source_url AS import_source_url,
                       im.visibility AS import_visibility,
                       im.created_at AS imported_at,
                       e.enclosure_type, e.enclosure_url, e.episode_url
                FROM episodes e
                JOIN podcasts p ON p.id=e.podcast_id
                LEFT JOIN user_episode_state us ON us.episode_id=e.id AND us.user_id={uid}
                LEFT JOIN artifacts a ON a.episode_id=e.id AND a.kind='audio'
                LEFT JOIN artifacts c ON c.episode_id=e.id AND c.kind='transcript_corrected'
                LEFT JOIN artifacts cai
                  ON cai.episode_id=e.id AND cai.kind='transcript_corrected_ai'
                LEFT JOIN episode_import_metadata im ON im.episode_id=e.id
                WHERE e.id IN ({placeholders})
                """,  # noqa: S608 - session integers + placeholders only
                matched_ids,
            ).fetchall()
        by_id = {int(row["id"]): row for row in detail_rows}
        rows = [by_id[eid] for eid in matched_ids if eid in by_id]

        payload: list[dict[str, Any]] = []
        for row in rows:
            item = dict(row)
            corrected_path = item.pop("_corrected_path", None)
            corrected_status = item.pop("_corrected_status", None)
            ai_corrected_path = item.pop("_ai_corrected_path", None)
            ai_corrected_status = item.pop("_ai_corrected_status", None)
            if not item["workspace_ready"]:
                item["workspace_ready"] = False
            elif self.corrected_file_exists is not None:
                item["workspace_ready"] = self.corrected_file_exists(
                    int(item["id"]),
                    corrected_path=corrected_path,
                    corrected_status=corrected_status,
                    ai_corrected_path=ai_corrected_path,
                    ai_corrected_status=ai_corrected_status,
                )
            elif self.corrected_available is not None:
                item["workspace_ready"] = self.corrected_available(int(item["id"]))
            else:
                item["workspace_ready"] = item["transcript_status"] == "succeeded"
            source_url = str(
                item.pop("import_source_url", None)
                or item.get("episode_url")
                or item.get("enclosure_url")
                or ""
            )
            source_type = item.get("import_source_type")
            video_id = (
                self.youtube_video_id(source_url)
                if source_type == "youtube" or item.get("enclosure_type") == "video/youtube"
                else None
            )
            item["media"] = {
                "kind": "youtube" if video_id else "audio",
                "source_url": source_url or None,
                "youtube_video_id": video_id,
            }
            item["description"] = self.truncate_text(
                self.plain_text(row["description"]),
                260,
            )
            payload.append(item)
        return payload

    def dismiss_inbox(self) -> dict[str, int]:
        uid = current_actor().user_id
        with self.database.connect() as connection:
            dismissed = int(
                connection.execute(
                    """
                    SELECT COUNT(*)
                    FROM user_episode_state state
                    JOIN episodes episode ON episode.id=state.episode_id
                    JOIN user_podcast_state podcast_state
                      ON podcast_state.podcast_id=episode.podcast_id
                     AND podcast_state.user_id=state.user_id
                    LEFT JOIN episode_import_metadata import
                      ON import.episode_id=episode.id
                    WHERE state.user_id=?
                      AND state.in_inbox=1
                      AND state.completed=0
                      AND podcast_state.following=1
                      AND COALESCE(import.source_type, '')<>'local_upload'
                    """,
                    (uid,),
                ).fetchone()[0]
            )
            connection.execute(
                """
                UPDATE user_episode_state
                SET in_inbox=0, updated_at=?
                WHERE user_id=?
                  AND in_inbox=1
                  AND completed=0
                  AND episode_id IN (
                      SELECT episode.id
                      FROM episodes episode
                      JOIN user_podcast_state podcast_state
                        ON podcast_state.podcast_id=episode.podcast_id
                       AND podcast_state.user_id=?
                      LEFT JOIN episode_import_metadata import
                        ON import.episode_id=episode.id
                      WHERE podcast_state.following=1
                        AND COALESCE(import.source_type, '')<>'local_upload'
                  )
                """,
                (self.now(), uid, uid),
            )
        return {"dismissed": dismissed}

    def remove_from_library(self, episode_id: int) -> dict[str, bool]:
        """Remove only the user's Library membership, preserving episode data."""

        # Loading first keeps the endpoint's 404 behavior consistent with the
        # other episode state operations while the membership delete remains
        # idempotent for repeated clicks or stale menu instances.
        self.database_episode_exists(episode_id)
        actor = current_actor()
        if actor.hosted:
            # The shared catalog stays intact; only this user's library forgets the episode.
            with self.database.connect() as connection:
                cursor = connection.execute(
                    """UPDATE user_episode_state
                       SET in_library=0, in_inbox=0, updated_at=?
                       WHERE user_id=? AND episode_id=? AND in_library=1""",
                    (self.now(), actor.user_id, episode_id),
                )
            return {"removed": cursor.rowcount > 0}
        with self.database.connect() as connection:
            cursor = connection.execute(
                """
                DELETE FROM corpus_episode_memberships
                WHERE episode_id=?
                  AND corpus_id=(SELECT id FROM search_corpora WHERE slug='library')
                """,
                (episode_id,),
            )
            connection.execute(
                """UPDATE user_episode_state
                   SET in_library=0, in_inbox=0, updated_at=?
                   WHERE user_id=? AND episode_id=?""",
                (self.now(), actor.user_id, episode_id),
            )
        return {"removed": cursor.rowcount > 0}

    def database_episode_exists(self, episode_id: int) -> None:
        with self.database.connect() as connection:
            if (
                connection.execute("SELECT 1 FROM episodes WHERE id=?", (episode_id,)).fetchone()
                is None
            ):
                raise LookupError(episode_id)
