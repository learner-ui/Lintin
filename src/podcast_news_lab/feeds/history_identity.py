"""Strict cross-source podcast anchors and older-only catalog selection."""

import unicodedata

from podcast_news_lab.schemas import EpisodeRecord, FeedResult, PodcastRecord


def identity_title(value: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKC", value).casefold() if c.isalnum())


def select_history(
    podcast: PodcastRecord, existing: list[EpisodeRecord], source: FeedResult
) -> tuple[list[EpisodeRecord], int]:
    if not existing or identity_title(podcast.title) != identity_title(source.podcast.title):
        raise ValueError("Podcast title/known episodes do not establish a source identity")
    # Require multiple unambiguous anchors, not title-only similarity. Ignore
    # typography/emoji but never strip substantive title words or episode numbers.
    anchors = set()
    for local in existing:
        matches = [
            item
            for item in source.episodes
            if identity_title(local.title) == identity_title(item.title)
            and abs((local.published_at - item.published_at).total_seconds()) <= 300
            and local.duration_seconds is not None
            and item.duration_seconds is not None
            and abs(local.duration_seconds - item.duration_seconds) <= 3
        ]
        if len(matches) == 1:
            anchors.add(matches[0].episode_key)
    if len(anchors) < 3:
        raise ValueError("Need at least three unique title/date/duration anchors")
    cutoff = min(item.published_at for item in existing)
    keys = {item.episode_key for item in existing}
    titles = {identity_title(item.title) for item in existing}
    selected = []
    for item in source.episodes:
        title = identity_title(item.title)
        if item.published_at >= cutoff or item.episode_key in keys or title in titles:
            continue
        selected.append(item)
        keys.add(item.episode_key)
        titles.add(title)
    return selected, len(anchors)
