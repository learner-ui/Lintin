"""Guest reads: public catalog metadata and explicitly published full samples.

The service owns the projection decisions; SQL lives in ``store`` and catalog
ranking in the discovery stores. Two boundaries are absolute: private episodes
look exactly like unknown ones (404), and a published sample is free full content
for guests and members alike until it is revoked or turns private.
"""

from __future__ import annotations

import copy
import json
import os
import threading
from collections import OrderedDict
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

from podcast_news_lab.accounts.actor import GUEST, acting_as
from podcast_news_lab.discovery.contracts import as_payload
from podcast_news_lab.discovery.store import SQLiteDiscoveryStore
from podcast_news_lab.episodes.persistence import EpisodeNotFoundError, EpisodePersistence
from podcast_news_lab.episodes.translation_service import EPISODE_TRANSLATION_LANGUAGES
from podcast_news_lab.feeds.external import youtube_video_id
from podcast_news_lab.presentation import truncate_text
from podcast_news_lab.public_view.store import PublicViewStore
from podcast_news_lab.sqlite_watermark import sqlite_mutation_token

SAMPLE_LIMIT = 6
SEARCH_MAX_LIMIT = 20
SEARCH_MAX_OFFSET = 9_900
_HOME_CACHE_MAX = 8
_EPISODE_CACHE_MAX = 16


class PublicViewError(Exception):
    status_code = 400


class PublicNotFound(PublicViewError):
    """Private and unknown ids are deliberately the same error."""

    status_code = 404


class PublicLoginRequired(PublicViewError):
    status_code = 401


class PublicViewService:
    def __init__(
        self,
        database: Any,
        *,
        discovery: SQLiteDiscoveryStore,
        persistence: EpisodePersistence,
        detail_service: Any,
        plain_text: Callable[[str], str],
        clock: Callable[[], str],
        self_signup: bool = False,
        signup_initial_credits: int = 200,
    ) -> None:
        self.database = database
        self.store = PublicViewStore(database)
        self.discovery = discovery
        self.persistence = persistence
        self.detail_service = detail_service
        self.plain_text = plain_text
        self.clock = clock
        self.self_signup = self_signup
        self.signup_initial_credits = signup_initial_credits
        self._cache_lock = threading.Lock()
        self._home_cache: OrderedDict[Any, tuple[dict[str, Any], bytes]] = OrderedDict()
        self._episode_cache: OrderedDict[Any, tuple[dict[str, Any], bytes]] = OrderedDict()

    @contextmanager
    def _read_session(self) -> Iterator[None]:
        read_session = getattr(self.database, "read_session", None)
        if callable(read_session):
            with read_session():
                yield
            return
        yield

    def _db_watermark(self) -> Any:
        token = sqlite_mutation_token(self.database)
        watermark_fn = getattr(self.database, "state_watermark", None)
        state_wm = watermark_fn() if callable(watermark_fn) else None
        if token is None and state_wm is None:
            return None
        return (token, state_wm)

    def _corrected_stat(self, episode_id: int) -> tuple[str, int, int] | None:
        path = self.persistence.detail_corrected_path(episode_id)
        if path is None:
            return None
        try:
            st = os.stat(path)
        except OSError:
            return None
        return (str(path), st.st_mtime_ns, st.st_size)

    def _row_processed(self, row: dict[str, Any]) -> bool:
        if row.get("_knowledge_ready"):
            return True
        return self.persistence.corrected_file_exists(
            int(row["id"]),
            corrected_path=row.get("_corrected_path"),
            corrected_status=row.get("_corrected_status"),
            ai_corrected_path=row.get("_ai_corrected_path"),
            ai_corrected_status=row.get("_ai_corrected_status"),
        )

    # Home and samples -------------------------------------------------------------------

    def _compute_home_entry(
        self, *, storefront: str | None = None
    ) -> tuple[dict[str, Any], bytes]:
        watermark = self._db_watermark()
        key = (watermark, storefront)
        if watermark is not None:
            with self._cache_lock:
                cached = self._home_cache.get(key)
                if cached is not None:
                    self._home_cache.move_to_end(key)
                    return cached
        with self._read_session():
            with acting_as(GUEST):
                payload = as_payload(
                    self.discovery.home(storefront=storefront, include_for_you=False)
                )
            # Recommendations are a member customization, never a guest Home rail.
            payload["for_you"] = []
            payload["samples"] = [
                self._metadata_payload(
                    row, processed=self._row_processed(row), sample=True, truncate_description=True
                )
                for row in self.store.published_sample_rows(limit=SAMPLE_LIMIT)
            ]
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        if watermark is not None:
            with self._cache_lock:
                self._home_cache[key] = (payload, encoded)
                self._home_cache.move_to_end(key)
                while len(self._home_cache) > _HOME_CACHE_MAX:
                    self._home_cache.popitem(last=False)
        return payload, encoded

    def home(self, *, storefront: str | None = None) -> dict[str, Any]:
        """The guest home projection: public rails plus the featured-sample shelf."""
        payload, _ = self._compute_home_entry(storefront=storefront)
        return copy.deepcopy(payload)

    def home_json(self, *, storefront: str | None = None) -> bytes:
        """Pre-encoded UTF-8 JSON for HTTP responses without repeated dict traversal."""
        _, encoded = self._compute_home_entry(storefront=storefront)
        return encoded

    def samples(self) -> list[dict[str, Any]]:
        with self._read_session():
            return [
                self._metadata_payload(
                    row, processed=self._row_processed(row), sample=True
                )
                for row in self.store.published_sample_rows(limit=SAMPLE_LIMIT)
            ]

    def _sample_card(self, episode_id: int) -> dict[str, Any]:
        row = self._public_row(episode_id)
        return self._metadata_payload(row, processed=self._processed(episode_id), sample=True)

    # Episodes ---------------------------------------------------------------------------

    def _compute_episode_entry(
        self, episode_id: int, *, include_related: bool = True
    ) -> tuple[dict[str, Any], bytes]:
        with self._read_session():
            row = self._public_row(episode_id)
            if not self.store.sample_published(episode_id):
                raise PublicLoginRequired("登录或注册后即可打开这期节目。")
            watermark = self._db_watermark()
            key = (
                (watermark, episode_id, include_related, self._corrected_stat(episode_id))
                if watermark is not None
                else None
            )
            if key is not None:
                with self._cache_lock:
                    cached = self._episode_cache.get(key)
                    if cached is not None:
                        self._episode_cache.move_to_end(key)
                        return cached
            payload = {
                "episode": self._metadata_payload(row, processed=True, sample=True),
                "sample": True,
                "locked": False,
                # Published samples are free public content for every viewer; the
                # service authorizes this read, so the member unlock gate is bypassed.
                "detail": self._sample_workspace(
                    episode_id, include_related=include_related
                ),
            }
            encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            if key is not None:
                with self._cache_lock:
                    self._episode_cache[key] = (payload, encoded)
                    self._episode_cache.move_to_end(key)
                    while len(self._episode_cache) > _EPISODE_CACHE_MAX:
                        self._episode_cache.popitem(last=False)
            return payload, encoded

    def episode(self, episode_id: int, *, include_related: bool = True) -> dict[str, Any]:
        """Only published samples may open the guest reading workspace."""
        payload, _ = self._compute_episode_entry(episode_id, include_related=include_related)
        return copy.deepcopy(payload)

    def episode_json(self, episode_id: int, *, include_related: bool = True) -> bytes:
        """Pre-encoded UTF-8 JSON after live public + sample authorization checks."""
        _, encoded = self._compute_episode_entry(episode_id, include_related=include_related)
        return encoded

    def metadata(self, episode_id: int) -> dict[str, Any]:
        with self._read_session():
            row = self._public_row(episode_id)
            return {
                "episode": self._metadata_payload(
                    row,
                    processed=self._processed(episode_id),
                    sample=self.store.sample_published(episode_id),
                )
            }

    def related(self, episode_id: int) -> list[dict[str, Any]]:
        with self._read_session():
            self._public_row(episode_id)
            if not self.store.sample_published(episode_id):
                raise PublicLoginRequired("登录后即可查看相关节目。")
            with acting_as(GUEST):
                return self.detail_service.related(episode_id)

    def translations(self, episode_id: int) -> list[dict[str, Any]]:
        with self._read_session():
            self._public_row(episode_id)
            if not self.store.sample_published(episode_id):
                raise PublicLoginRequired("登录后即可查看这期节目的翻译。")
            rows = {row["task"]: row for row in self.store.completed_translations(episode_id)}
        result = []
        for code, language in EPISODE_TRANSLATION_LANGUAGES.items():
            row = rows.get(language["task"])
            if row is None:
                continue
            output = json.loads(row["output_json"] or "{}")
            if not isinstance(output, dict) or not output:
                continue
            result.append(
                {
                    "language_code": code,
                    "language_label": language["label"],
                    "short_code": language["short_code"],
                    "status": "SUCCEEDED",
                    "output": output,
                }
            )
        return result

    def _sample_workspace(self, episode_id: int, *, include_related: bool = True) -> dict[str, Any]:
        # One workspace model, always projected without a member identity.
        with acting_as(GUEST):
            detail = self.detail_service.get(
                episode_id,
                include_related=include_related,
                access_gate=None,
            )
        detail["highlights"] = []
        detail["clips"] = []
        detail["artifacts"] = []
        detail["speaker_diarization"] = None
        detail["ai"] = {
            "knowledge": detail["ai"]["knowledge"],
            "review": None,
            "cleanup": None,
            "settings": {
                "enabled": False,
                "configured": False,
                "active_provider_id": None,
                "providers": [],
            },
        }
        return detail

    # Podcasts ---------------------------------------------------------------------------

    def podcast(self, podcast_id: int) -> dict[str, Any]:
        with self._read_session():
            row = self.store.public_podcast(podcast_id)
            if row is None:
                raise PublicNotFound("Podcast not found")
            episodes = self.store.public_podcast_episodes(podcast_id, limit=50, offset=0)
        return {
            "podcast": {
                "id": int(row["id"]),
                "title": str(row["title"]),
                "author": row["author"],
                "description": self.plain_text(str(row["description"] or "")),
                "image_url": row["image_url"],
                "feed_url": row["feed_url"]
                if str(row["feed_url"] or "").startswith(("http://", "https://"))
                else "",
                "episode_count": int(row["public_episode_count"]),
            },
            "episodes": [
                self._metadata_payload(
                    dict(episode), processed=None, sample=False, truncate_description=True
                )
                for episode in episodes
            ],
        }

    def podcast_episodes(
        self, podcast_id: int, *, limit: int, offset: int, sort: str
    ) -> list[dict[str, Any]]:
        with self._read_session():
            if self.store.public_podcast(podcast_id) is None:
                raise PublicNotFound("Podcast not found")
            rows = self.store.public_podcast_episodes(
                podcast_id,
                limit=limit,
                offset=offset,
                sort=sort,
                include_processing=True,
            )
        return [
            {
                "id": r["id"],
                "podcast_id": r["podcast_id"],
                "title": r["title"],
                "podcast_title": r["podcast_title"],
                "published_at": r["published_at"],
                "duration_seconds": r["duration_seconds"],
                "description": truncate_text(self.plain_text(str(r["description"] or "")), 260),
                "episode_image_url": r.get("image_url"),
                "podcast_image_url": r.get("podcast_image_url"),
                "workspace_ready": self._row_processed(r),
            }
            for r in rows
        ]

    # Search -----------------------------------------------------------------------------

    def search(self, query: str, *, limit: int = 10, offset: int = 0) -> dict[str, Any]:
        """Catalog metadata search for guests: bounded LIKE over the public corpus only.

        Transcript full-text search stays behind login, so no locked transcript text
        can leak through a guest query.
        """

        cleaned = " ".join(query.split())
        if not cleaned:
            return {"query": "", "episodes": [], "podcasts": []}
        bounded_limit = max(1, min(limit, SEARCH_MAX_LIMIT))
        bounded_offset = max(0, min(offset, SEARCH_MAX_OFFSET))
        pattern = _like_pattern(cleaned)
        with self._read_session():
            episode_rows = self.store.search_episodes(
                pattern, limit=bounded_limit, offset=bounded_offset
            )
            podcast_rows = self.store.search_podcasts(
                pattern, limit=bounded_limit, offset=bounded_offset
            )
        return {
            "query": cleaned,
            "episodes": [
                self._metadata_payload(
                    dict(row), processed=None, sample=False, truncate_description=True
                )
                for row in episode_rows
            ],
            "podcasts": [
                {
                    "id": int(row["id"]),
                    "title": str(row["title"]),
                    "author": row["author"],
                    "description": self.plain_text(str(row["description"] or "")),
                    "image_url": row["image_url"],
                    "episode_count": int(row["public_episode_count"]),
                }
                for row in podcast_rows
            ],
        }

    # Sample administration ---------------------------------------------------------------

    def publish_sample(self, episode_id: int, *, published_by: int, note: str | None) -> bool:
        """Publish one public episode as a featured sample; private episodes refuse."""

        with self._read_session():
            self._public_row(episode_id)
            if not self._processed(episode_id):
                return False
        return self.store.publish_sample(
            episode_id,
            published_by=published_by,
            published_at=self.clock(),
            note=note,
        )

    def revoke_sample(self, episode_id: int) -> bool:
        return self.store.revoke_sample(episode_id, self.clock())

    def config(self) -> dict[str, Any]:
        return {"self_signup": self.self_signup, "initial_credits": self.signup_initial_credits}

    def sitemap(self) -> dict[str, Any]:
        """Public URLs only: samples, browsable podcasts and recent public episodes.

        Private episodes, personal pages and the login page never appear here, so
        a revoked sample leaves the sitemap with its next read.
        """

        with self._read_session():
            samples = self.store.published_samples(limit=50)
            podcasts = self.store.public_podcast_ids(limit=200)
        return {
            "samples": samples,
            "podcasts": podcasts,
            "episodes": list(samples),
        }

    # Payload helpers ----------------------------------------------------------------------

    def _public_row(self, episode_id: int) -> dict[str, Any]:
        row = self.store.public_episode(episode_id)
        if row is None:
            raise PublicNotFound("Episode not found")
        return row

    def _processed(self, episode_id: int) -> bool:
        try:
            return bool(self.persistence.has_processed_content(episode_id))
        except EpisodeNotFoundError:
            raise PublicNotFound("Episode not found") from None

    def _metadata_payload(
        self,
        row: dict[str, Any],
        *,
        processed: bool | None,
        sample: bool,
        truncate_description: bool = False,
    ) -> dict[str, Any]:
        source_url = str(row["enclosure_url"] or "")
        video_id = youtube_video_id(source_url)
        cleaned_desc = self.plain_text(str(row["description"] or ""))
        payload = {
            "id": int(row["id"]),
            "title": str(row["title"]),
            "published_at": row["published_at"],
            "duration_seconds": row["duration_seconds"],
            "description": (
                truncate_text(cleaned_desc, 260) if truncate_description else cleaned_desc
            ),
            "image_url": row["image_url"],
            "podcast": {
                "id": int(row["podcast_id"]),
                "title": str(row["podcast_title"]),
                "image_url": row["podcast_image_url"],
                "author": row.get("podcast_author"),
            },
            "media": {
                "kind": "youtube" if video_id else "audio",
                "youtube_video_id": video_id,
            },
            "audio_url": f"/api/episodes/{int(row['id'])}/audio",
            "sample": sample,
        }
        if processed is not None:
            payload["processed"] = processed
        return payload


def _like_pattern(query: str) -> str:
    """Escape LIKE wildcards so a guest query is a literal substring match."""

    escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"
