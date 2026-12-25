"""Durable history snapshots, per-podcast leases and append-only transactions."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta

from podcast_news_lab.db import Database
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord
from podcast_news_lab.search.public_corpus_store import SQLitePublicCorpusStore


class HistoryBusy(RuntimeError):
    pass


class CatalogHistoryStore:
    def __init__(self, database: Database):
        self.database = database

    def context(self, podcast_id: int):
        with self.database.connect() as con:
            row = con.execute("SELECT * FROM podcasts WHERE id=?", (podcast_id,)).fetchone()
            if row is None:
                raise LookupError("Podcast not found")
            episodes = con.execute(
                "SELECT * FROM episodes WHERE podcast_id=?", (podcast_id,)
            ).fetchall()
        return PodcastRecord.model_validate(dict(row)), [
            EpisodeRecord.model_validate(dict(e)) for e in episodes
        ]

    def state(self, podcast_id: int) -> dict:
        with self.database.connect() as con:
            if not con.execute("SELECT 1 FROM podcasts WHERE id=?", (podcast_id,)).fetchone():
                raise LookupError("Podcast not found")
            row = con.execute(
                "SELECT * FROM podcast_catalog_history WHERE podcast_id=?", (podcast_id,)
            ).fetchone()
        return dict(row) if row else {"status": "unknown", "pending_json": "[]", "source_offset": 0}

    def claim(self, podcast_id: int, request_key: str):
        now = datetime.now(UTC)
        token = uuid.uuid4().hex
        with self.database.transaction() as con:
            con.execute("BEGIN IMMEDIATE")
            result = con.execute(
                "SELECT result_json FROM podcast_catalog_history_requests WHERE podcast_id=? "
                "AND request_key=?",
                (podcast_id, request_key),
            ).fetchone()
            if result:
                return None, json.loads(result[0])
            con.execute(
                "INSERT OR IGNORE INTO podcast_catalog_history(podcast_id) VALUES (?)",
                (podcast_id,),
            )
            changed = con.execute(
                "UPDATE podcast_catalog_history SET "
                "lease_token=?,lease_until=?,error_message=NULL WHERE podcast_id=? AND "
                "(lease_until IS NULL OR lease_until<?)",
                (token, (now + timedelta(minutes=10)).isoformat(), podcast_id, now.isoformat()),
            ).rowcount
            if not changed:
                raise HistoryBusy("历史目录正在加载，请稍后重试")
        return token, None

    def fail(self, podcast_id: int, token: str, error: str):
        with self.database.transaction() as con:
            con.execute(
                "UPDATE podcast_catalog_history SET "
                "lease_token=NULL,lease_until=NULL,error_message=? WHERE podcast_id=? AND "
                "lease_token=?",
                (error[:500], podcast_id, token),
            )

    def complete(
        self,
        podcast_id: int,
        token: str,
        request_key: str,
        *,
        podcast: PodcastRecord,
        pending: list[EpisodeRecord],
        source_url: str,
        kind: str,
        offset: int,
        terminal: str,
        metadata: PodcastRecord | None = None,
    ):
        now = datetime.now(UTC).isoformat()
        selected, rest = pending[:20], pending[20:]
        with self.database.transaction() as con:
            con.execute("BEGIN IMMEDIATE")
            lease = con.execute(
                "SELECT lease_token FROM podcast_catalog_history WHERE podcast_id=?", (podcast_id,)
            ).fetchone()
            if not lease or lease[0] != token:
                raise HistoryBusy("History request was superseded")
            if metadata is not None and kind == "youtube":
                con.execute(
                    "UPDATE podcasts SET title=COALESCE(NULLIF(?,''),title), "
                    "author=COALESCE(NULLIF(?,''),author), "
                    "image_url=COALESCE(NULLIF(?,''),image_url), "
                    "description=COALESCE(NULLIF(?,''),description) WHERE id=?",
                    (
                        metadata.title,
                        metadata.author,
                        metadata.image_url,
                        metadata.description,
                        podcast_id,
                    ),
                )
            ids = ()
            if selected:
                feed = FeedResult(
                    podcast=podcast,
                    episodes=selected,
                    requested_count=20,
                    available_count=len(pending),
                )
                result = SQLitePublicCorpusStore(self.database).sync_catalog(
                    feed,
                    discovery_source=f"catalog-history:{source_url}",
                    processing_policy="metadata_only",
                    append_only=True,
                    connection=con,
                )
                ids = result.episode_ids
            status = "more" if rest or terminal == "more" else terminal
            payload = {"added": len(ids), "has_more": status == "more", "status": status}
            con.execute(
                "UPDATE podcast_catalog_history SET "
                "source_url=?,source_kind=?,source_offset=?,pending_json=?,status=?,t"
                "erminal_status=?,checked_at=?,lease_token=NULL,lease_until=NULL,e"
                "rror_message=NULL WHERE podcast_id=? AND lease_token=?",
                (
                    source_url,
                    kind,
                    offset,
                    json.dumps([e.model_dump(mode="json") for e in rest], ensure_ascii=False),
                    status,
                    terminal,
                    now,
                    podcast_id,
                    token,
                ),
            )
            con.execute(
                "INSERT INTO podcast_catalog_history_requests VALUES (?,?,?,?)",
                (podcast_id, request_key, json.dumps(payload), now),
            )
        return payload
