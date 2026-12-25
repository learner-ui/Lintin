"""One requested history batch; never runs from an ordinary catalog GET."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

from podcast_news_lab.library.catalog_history_sources import CatalogHistorySources
from podcast_news_lab.library.catalog_history_store import CatalogHistoryStore
from podcast_news_lab.schemas import EpisodeRecord


class CatalogHistoryService:
    def __init__(self, store: CatalogHistoryStore, sources: CatalogHistorySources | None = None):
        self.store = store
        self.sources = sources or CatalogHistorySources()

    @staticmethod
    def expired(state: dict) -> bool:
        checked = state.get("checked_at")
        return bool(
            checked and datetime.fromisoformat(checked) < datetime.now(UTC) - timedelta(days=1)
        )

    def status(self, podcast_id: int) -> dict:
        state = self.store.state(podcast_id)
        status = "unknown" if self.expired(state) else state["status"]
        return {"status": status, "has_more": status not in {"exhausted", "limited"}}

    def load(self, podcast_id: int, request_key: str) -> dict:
        podcast, known = self.store.context(podcast_id)
        token, replay = self.store.claim(podcast_id, request_key)
        if replay is not None:
            return replay
        try:
            state = self.store.state(podcast_id)
            if self.expired(state):
                state.update(pending_json="[]", source_offset=0, status="unknown")
            pending = [EpisodeRecord.model_validate(e) for e in json.loads(state["pending_json"])]
            source = state.get("source_url") or podcast.feed_url
            kind = state.get("source_kind") or "rss"
            offset = state.get("source_offset", 0)
            terminal = state.get("terminal_status", "exhausted")
            metadata = None
            if not pending and state["status"] not in {"exhausted", "limited"}:
                # Bound source scanning when a channel's first pages are already
                # known. No unbounded crawl merely because the sentinel is visible.
                for _ in range(3):
                    pending, source, kind, offset, terminal, metadata = self.sources.fetch(
                        podcast, known, state
                    )
                    state.update(source_url=source, source_kind=kind, source_offset=offset)
                    if pending or terminal != "more":
                        break

            return self.store.complete(
                podcast_id,
                token,
                request_key,
                podcast=podcast,
                pending=pending,
                source_url=source,
                kind=kind,
                offset=offset,
                terminal=terminal,
                metadata=metadata,
            )
        except Exception as error:
            self.store.fail(podcast_id, token, str(error))
            raise
