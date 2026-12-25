from __future__ import annotations

import logging
import re
import unicodedata
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from html.parser import HTMLParser
from typing import Protocol
from urllib.parse import urlsplit

from podcast_news_lab.episodes.shownotes_store import (
    EpisodeShownotesCandidate,
    EpisodeShownotesStore,
)
from podcast_news_lab.feeds.external import fetch_xiaoyuzhou, is_xiaoyuzhou_url
from podcast_news_lab.presentation.episode_text import sanitize_show_notes
from podcast_news_lab.schemas import FeedResult

_SOURCE_TYPE = "xiaoyuzhou"
_PUBLISHED_TOLERANCE_SECONDS = 300
_DURATION_TOLERANCE_SECONDS = 3


class _EpisodeIdentity(Protocol):
    title: str
    published_at: datetime
    duration_seconds: float | None


class XiaoyuzhouFetcher(Protocol):
    def __call__(
        self,
        url: str,
        limit: int,
        *,
        timeout_seconds: float = 30,
    ) -> FeedResult: ...


@dataclass(frozen=True)
class ShownotesFacts:
    images: int
    links: int
    text_characters: int


@dataclass(frozen=True)
class EpisodeShownotesSyncReport:
    podcast_id: int
    status: str
    source_feed_url: str | None
    candidate_count: int
    matched_count: int
    updated_episode_ids: tuple[int, ...]
    skipped_episode_ids: tuple[int, ...]
    failures: tuple[str, ...]
    dry_run: bool = False
    source_episode_count: int = 0
    source_available_count: int = 0
    source_window_complete: bool = True
    would_update_episode_ids: tuple[int, ...] = ()
    unmatched_episode_ids: tuple[int, ...] = ()
    unchanged_episode_ids: tuple[int, ...] = ()
    rejected_episode_ids: tuple[int, ...] = ()

    def as_dict(self) -> dict[str, object]:
        return {
            "podcast_id": self.podcast_id,
            "status": self.status,
            "source_feed_url": self.source_feed_url,
            "candidate_count": self.candidate_count,
            "matched_count": self.matched_count,
            "updated_episode_ids": list(self.updated_episode_ids),
            "skipped_episode_ids": list(self.skipped_episode_ids),
            "failures": list(self.failures),
            "dry_run": self.dry_run,
            "source_episode_count": self.source_episode_count,
            "source_available_count": self.source_available_count,
            "source_window_complete": self.source_window_complete,
            "would_update_episode_ids": list(self.would_update_episode_ids),
            "unmatched_episode_ids": list(self.unmatched_episode_ids),
            "unchanged_episode_ids": list(self.unchanged_episode_ids),
            "rejected_episode_ids": list(self.rejected_episode_ids),
        }


class _ShownotesFactsParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.images = 0
        self.links = 0
        self.text_characters = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = dict(attrs)
        if tag == "img" and values.get("src"):
            self.images += 1
        elif tag == "a" and values.get("href"):
            self.links += 1

    def handle_data(self, data: str) -> None:
        self.text_characters += len("".join(data.split()))


def shownotes_facts(value: str) -> ShownotesFacts:
    parser = _ShownotesFactsParser()
    parser.feed(sanitize_show_notes(value))
    parser.close()
    return ShownotesFacts(
        images=parser.images,
        links=parser.links,
        text_characters=parser.text_characters,
    )


def _normalized_title(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value).casefold()
    return re.sub(r"\s+", "", normalized)


def episode_identity_matches(local: _EpisodeIdentity, source: _EpisodeIdentity) -> bool:
    if _normalized_title(local.title) != _normalized_title(source.title):
        return False
    published_delta = abs((local.published_at - source.published_at).total_seconds())
    if published_delta > _PUBLISHED_TOLERANCE_SECONDS:
        return False
    if local.duration_seconds is None or source.duration_seconds is None:
        return False
    return abs(local.duration_seconds - source.duration_seconds) <= _DURATION_TOLERANCE_SECONDS


def _is_xiaoyuzhou_podcast_url(value: str) -> bool:
    if not is_xiaoyuzhou_url(value):
        return False
    return urlsplit(value).path.rstrip("/").startswith("/podcast/")


def _is_richer(source: ShownotesFacts, local: ShownotesFacts) -> bool:
    return source.links > local.links or source.images > local.images


class EpisodeShownotesSyncService:
    def __init__(
        self,
        store: EpisodeShownotesStore,
        *,
        fetcher: XiaoyuzhouFetcher = fetch_xiaoyuzhou,
        timeout_seconds: float = 30,
        max_candidates: int = 5,
        source_list_limit: int = 50,
        logger: logging.Logger | None = None,
    ) -> None:
        self.store = store
        self.fetcher = fetcher
        self.timeout_seconds = timeout_seconds
        self.max_candidates = max_candidates
        self.source_list_limit = source_list_limit
        self.logger = logger or logging.getLogger(__name__)

    def sync(
        self,
        *,
        podcast_id: int,
        episode_ids: Sequence[int] | None,
        primary_feed_url: str,
        dry_run: bool = False,
    ) -> EpisodeShownotesSyncReport:
        candidates = self.store.list_missing_candidates(
            podcast_id=podcast_id,
            episode_ids=episode_ids,
            limit=self.max_candidates,
        )
        if not candidates:
            return self._report(podcast_id, "current", None, (), (), (), (), dry_run=dry_run)

        source_feed_url, source_failures = self._resolve_source_feed(
            podcast_id=podcast_id,
            primary_feed_url=primary_feed_url,
        )
        if source_feed_url is None:
            status = "failed" if source_failures else "not_configured"
            return self._report(
                podcast_id,
                status,
                None,
                candidates,
                (),
                tuple(candidate.episode_id for candidate in candidates),
                source_failures,
                dry_run=dry_run,
            )

        try:
            source_feed = self._fetch(source_feed_url, self.source_list_limit)
        except Exception as exc:  # noqa: BLE001 - preserve the primary metadata refresh
            failure = f"source list fetch failed: {exc}"
            self.logger.warning("Shownotes sync podcast %s: %s", podcast_id, failure)
            return self._report(
                podcast_id,
                "failed",
                source_feed_url,
                candidates,
                (),
                tuple(candidate.episode_id for candidate in candidates),
                (failure,),
                dry_run=dry_run,
            )

        matched_count = 0
        updated: list[int] = []
        would_update: list[int] = []
        skipped: list[int] = []
        unmatched: list[int] = []
        unchanged: list[int] = []
        rejected: list[int] = []
        failures: list[str] = []
        direct_source = _is_xiaoyuzhou_podcast_url(primary_feed_url)
        for candidate in candidates:
            matches = [
                episode
                for episode in source_feed.episodes
                if episode_identity_matches(candidate, episode)
            ]
            if len(matches) > 1:
                rejected.append(candidate.episode_id)
                skipped.append(candidate.episode_id)
                continue
            match_url = matches[0].episode_url if matches else None
            if not matches and direct_source and candidate.episode_url:
                match_url = candidate.episode_url
            if not match_url:
                unmatched.append(candidate.episode_id)
                skipped.append(candidate.episode_id)
                continue
            matched_count += 1
            if not is_xiaoyuzhou_url(match_url):
                rejected.append(candidate.episode_id)
                skipped.append(candidate.episode_id)
                continue
            try:
                detail_feed = self._fetch(match_url, 1)
            except Exception as exc:  # noqa: BLE001 - isolate one public detail failure
                failures.append(f"episode {candidate.episode_id}: {exc}")
                skipped.append(candidate.episode_id)
                continue
            if (
                len(detail_feed.episodes) != 1
                or not _same_source_podcast(source_feed_url, detail_feed.podcast.feed_url)
                or not episode_identity_matches(candidate, detail_feed.episodes[0])
            ):
                rejected.append(candidate.episode_id)
                skipped.append(candidate.episode_id)
                continue
            detail = detail_feed.episodes[0]
            if not _is_richer(
                shownotes_facts(detail.description),
                shownotes_facts(candidate.description),
            ):
                unchanged.append(candidate.episode_id)
                skipped.append(candidate.episode_id)
                continue
            if dry_run:
                would_update.append(candidate.episode_id)
                continue
            try:
                self.store.upsert_source(
                    candidate.episode_id,
                    source_type=_SOURCE_TYPE,
                    source_url=match_url,
                    shownotes_html=detail.description,
                )
            except Exception as exc:  # noqa: BLE001 - preserve other candidate writes
                failures.append(f"episode {candidate.episode_id}: source write failed: {exc}")
                skipped.append(candidate.episode_id)
                continue
            updated.append(candidate.episode_id)

        actionable = updated or would_update
        status = "partial" if failures and actionable else "failed" if failures else "complete"
        report = self._report(
            podcast_id,
            status,
            source_feed_url,
            candidates,
            tuple(updated),
            tuple(skipped),
            tuple(failures),
            matched_count=matched_count,
            dry_run=dry_run,
            source_episode_count=len(source_feed.episodes),
            source_available_count=source_feed.available_count,
            would_update_episode_ids=tuple(would_update),
            unmatched_episode_ids=tuple(unmatched),
            unchanged_episode_ids=tuple(unchanged),
            rejected_episode_ids=tuple(rejected),
        )
        log = self.logger.warning if failures else self.logger.info
        log(
            "Shownotes sync podcast %s: status=%s candidates=%s matched=%s updated=%s failures=%s",
            podcast_id,
            status,
            len(candidates),
            matched_count,
            len(updated),
            len(failures),
        )
        return report

    def _resolve_source_feed(
        self,
        *,
        podcast_id: int,
        primary_feed_url: str,
    ) -> tuple[str | None, tuple[str, ...]]:
        if _is_xiaoyuzhou_podcast_url(primary_feed_url):
            return primary_feed_url, ()
        seed = self.store.latest_source_seed(
            podcast_id=podcast_id,
            source_type=_SOURCE_TYPE,
        )
        if seed is None:
            return None, ()
        try:
            seed_feed = self._fetch(seed.source_url, 1)
            if len(seed_feed.episodes) != 1:
                raise ValueError("source seed returned an unexpected episode count")
            if not episode_identity_matches(seed, seed_feed.episodes[0]):
                raise ValueError("source seed identity does not match the local episode")
            source_feed_url = seed_feed.podcast.feed_url
            if not _is_xiaoyuzhou_podcast_url(source_feed_url):
                raise ValueError("source seed did not resolve to a Xiaoyuzhou podcast")
            return source_feed_url, ()
        except Exception as exc:  # noqa: BLE001 - report without failing primary refresh
            failure = f"source seed validation failed: {exc}"
            self.logger.warning("Shownotes sync podcast %s: %s", podcast_id, failure)
            return None, (failure,)

    def _fetch(self, url: str, limit: int) -> FeedResult:
        return self.fetcher(url, limit, timeout_seconds=self.timeout_seconds)

    @staticmethod
    def _report(
        podcast_id: int,
        status: str,
        source_feed_url: str | None,
        candidates: Sequence[EpisodeShownotesCandidate],
        updated_episode_ids: tuple[int, ...],
        skipped_episode_ids: tuple[int, ...],
        failures: tuple[str, ...],
        *,
        matched_count: int = 0,
        dry_run: bool = False,
        source_episode_count: int = 0,
        source_available_count: int = 0,
        would_update_episode_ids: tuple[int, ...] = (),
        unmatched_episode_ids: tuple[int, ...] = (),
        unchanged_episode_ids: tuple[int, ...] = (),
        rejected_episode_ids: tuple[int, ...] = (),
    ) -> EpisodeShownotesSyncReport:
        return EpisodeShownotesSyncReport(
            podcast_id=podcast_id,
            status=status,
            source_feed_url=source_feed_url,
            candidate_count=len(candidates),
            matched_count=matched_count,
            updated_episode_ids=updated_episode_ids,
            skipped_episode_ids=skipped_episode_ids,
            failures=failures,
            dry_run=dry_run,
            source_episode_count=source_episode_count,
            source_available_count=source_available_count,
            source_window_complete=source_available_count <= source_episode_count,
            would_update_episode_ids=would_update_episode_ids,
            unmatched_episode_ids=unmatched_episode_ids,
            unchanged_episode_ids=unchanged_episode_ids,
            rejected_episode_ids=rejected_episode_ids,
        )


def _same_source_podcast(expected: str, actual: str) -> bool:
    return expected.rstrip("/") == actual.rstrip("/")


def store_xiaoyuzhou_episode_pages(
    store: EpisodeShownotesStore,
    *,
    fetch: XiaoyuzhouFetcher,
    pause: Callable[[float], None],
    budget: int,
    timeout_seconds: float = 30,
) -> dict[str, int]:
    """A Xiaoyuzhou show page lists episodes as flattened text, losing paragraphs, links and
    images; each episode's own page is the authoritative Shownotes. Fetch it once per episode
    (the stored copy marks it done), spaced out and bounded per run."""
    stored = rejected = failed = 0
    episodes = store.list_xiaoyuzhou_episodes_without_source(limit=budget)
    for episode in episodes:
        try:
            page = fetch(episode.episode_url, 1, timeout_seconds=timeout_seconds)
        except Exception as exc:  # noqa: BLE001 - one unreadable page keeps the flattened text
            failed += 1
            logging.getLogger(__name__).warning(
                "Xiaoyuzhou Shownotes %s: %s", episode.episode_id, exc
            )
        else:
            detail = page.episodes[0] if len(page.episodes) == 1 else None
            if detail is None or detail.episode_key != episode.episode_key:
                rejected += 1
            elif detail.description and detail.description.strip():
                store.upsert_source(
                    episode.episode_id,
                    source_type=_SOURCE_TYPE,
                    source_url=episode.episode_url,
                    shownotes_html=detail.description,
                )
                stored += 1
        pause(0.5)
    return {"checked": len(episodes), "stored": stored, "rejected": rejected, "failed": failed}
