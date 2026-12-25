"""Metadata-only history source resolution, with strict cross-source anchors."""

from __future__ import annotations

import logging
from urllib.parse import urlsplit

import httpx

from podcast_news_lab.discovery.apple_directory import AppleDirectoryClient
from podcast_news_lab.feeds.external import (
    _default_youtube_extractor,
    external_source_kind,
    fetch_xiaoyuzhou,
    fetch_youtube,
)
from podcast_news_lab.feeds.history_identity import identity_title, select_history
from podcast_news_lab.feeds.rss import fetch_rss
from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord


class CatalogHistorySources:
    def __init__(self, *, rss=fetch_rss, xiaoyuzhou=fetch_xiaoyuzhou, directory=None, youtube=None):
        self.rss = rss
        self.xiaoyuzhou = xiaoyuzhou
        self.directory = directory or AppleDirectoryClient()
        self.youtube = youtube or self.youtube_page

    @staticmethod
    def youtube_page(url: str, offset: int) -> FeedResult:
        # A videos tab is a single ordered collection, not multiple channel tabs.
        parsed = urlsplit(url)
        if parsed.path.rstrip("/").split("/")[-1] not in {
            "videos",
            "shorts",
            "streams",
            "watch",
            "playlist",
        }:
            url = parsed._replace(
                path=parsed.path.rstrip("/") + "/videos", query="", fragment=""
            ).geturl()
        return fetch_youtube(
            url,
            21,
            extractor=lambda target, count: _default_youtube_extractor(
                target, count, offset=offset
            ),
        )

    @staticmethod
    def older(
        feed: FeedResult, known: list[EpisodeRecord], *, enforce_cutoff: bool = True
    ) -> list[EpisodeRecord]:
        keys = {e.episode_key for e in known}
        media = {e.enclosure_url for e in known}
        cutoff = min((e.published_at for e in known), default=None)
        selected = []
        for item in sorted(
            feed.episodes, key=lambda e: (e.published_at, e.episode_key), reverse=True
        ):
            if (
                item.episode_key in keys
                or item.enclosure_url in media
                or (enforce_cutoff and cutoff and item.published_at > cutoff)
            ):
                continue
            selected.append(item)
            keys.add(item.episode_key)
            media.add(item.enclosure_url)
        return selected

    def fetch(self, podcast: PodcastRecord, known: list[EpisodeRecord], state: dict):
        kind = external_source_kind(podcast.feed_url) or "rss"
        source = state.get("source_url") or podcast.feed_url
        if kind == "youtube":
            offset = int(state.get("source_offset", 0))
            feed = self.youtube(source, offset)
            # Inspect 21, consume20; the lookahead is fetched again on demand.
            consumed = feed.episodes[:20]
            page = feed.model_copy(update={"episodes": consumed})
            terminal = (
                "more"
                if len(feed.episodes) > 20 or offset + len(consumed) < feed.available_count
                else "exhausted"
            )
            return (
                self.older(page, known, enforce_cutoff=False),
                source,
                kind,
                offset + len(consumed),
                terminal,
                feed.podcast,
            )
        if kind == "rss":
            feed = self.rss(source, requested_count=10000, timeout_seconds=30)
            terminal = "limited" if feed.available_count > len(feed.episodes) else "exhausted"
            return self.older(feed, known), source, kind, 0, terminal, None
        # The public Xiaoyuzhou page is windowed. Search candidates are hints,
        # never identities: require three unique title/date/duration anchors.
        public = self.xiaoyuzhou(podcast.feed_url, limit=50, timeout_seconds=20)
        anchors = list({e.episode_key: e for e in [*known, *public.episodes]}.values())
        candidates = (
            [source]
            if state.get("source_kind") == "verified_rss"
            else [
                item.feed_url
                for item in self.directory.search_podcasts(
                    query=podcast.title, country="cn", limit=5
                )
                if item.feed_url and identity_title(item.title) == identity_title(podcast.title)
            ][:3]
        )
        # This provider's old s1 host has an expired certificate. Its current
        # public host was verified with 17 episode anchors on 2026-09-18.
        # Treat the URL only as a hint; the same strict identity check below
        # remains mandatory, and never disable TLS or rewrite arbitrary hosts.
        for candidate in list(candidates):
            parsed = urlsplit(candidate)
            if parsed.scheme == "https" and parsed.netloc == "s1.proxy.wavpub.com":
                candidates.append(parsed._replace(netloc="proxy.wavpub.com").geturl())
        failures = []
        for candidate in candidates:
            if external_source_kind(candidate):
                continue
            try:
                feed = self.rss(candidate, requested_count=10000, timeout_seconds=20)
            except (httpx.HTTPError, ValueError, RuntimeError, OSError) as error:
                failures.append(error)
                logging.getLogger(__name__).warning(
                    "History candidate unavailable: %s: %s", candidate, error
                )
                continue
            try:
                # Identity verification only; selection must use the persisted
                # catalog cutoff, not the public page's shorter recent window.
                select_history(podcast, anchors, feed)
            except ValueError as error:
                logging.getLogger(__name__).warning(
                    "History source rejected: %s: %s", candidate, error
                )
                continue
            terminal = "limited" if feed.available_count > len(feed.episodes) else "exhausted"
            return self.older(feed, known), candidate, "verified_rss", 0, terminal, None
        if failures:
            # Don't turn an outage into a cached exhausted/limited result.
            raise RuntimeError("No verified history source is currently reachable") from failures[
                -1
            ]
        return self.older(public, known), podcast.feed_url, kind, 0, "limited", None
