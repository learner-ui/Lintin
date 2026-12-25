"""Cross-source show identity for discovery v4 (ADR 0002).

The same Chinese show is often charted twice: once through its Apple Podcasts RSS feed and
once through its Xiaoyuzhou page. Their feeds and even author names differ, so a show is only
merged when the normalized titles match and either an author contains the other or the two
records share at least one episode title. Snapshots keep the raw per-source facts; ranking,
search and later syncs read through these aliases. Nothing here reads the database.
"""

from __future__ import annotations

import unicodedata
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass


@dataclass(frozen=True)
class PodcastIdentity:
    podcast_id: int
    title: str
    author: str | None
    has_apple_id: bool
    episode_titles: frozenset[str]
    feed_url: str = ""


# Records built from a platform page rather than a real RSS feed carry only recent items.
_PAGE_FEEDS = ("xiaoyuzhoufm.com/podcast/", "youtube.com/")


def is_page_record(feed_url: str | None) -> bool:
    return any(marker in (feed_url or "") for marker in _PAGE_FEEDS)


def normalize_text(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", value or "").casefold()
    return "".join(char for char in text if char.isalnum())


def same_show(left: PodcastIdentity, right: PodcastIdentity) -> bool:
    left_author, right_author = normalize_text(left.author), normalize_text(right.author)
    authors_overlap = bool(left_author and right_author) and (
        left_author in right_author or right_author in left_author
    )
    return authors_overlap or bool(left.episode_titles & right.episode_titles)


def canonical_aliases(identities: Iterable[PodcastIdentity]) -> dict[int, int]:
    """Map each duplicate podcast id to the record that represents the show.

    The Apple-listed record wins, then any real RSS feed over a page-built record, because
    those carry the full episode history; ties fall back to the oldest id so the choice is
    stable between reads.
    """
    by_title: dict[str, list[PodcastIdentity]] = defaultdict(list)
    for identity in identities:
        key = normalize_text(identity.title)
        if key:
            by_title[key].append(identity)
    aliases: dict[int, int] = {}
    for group in by_title.values():
        ordered = sorted(
            group,
            key=lambda item: (
                not item.has_apple_id,
                is_page_record(item.feed_url),
                item.podcast_id,
            ),
        )
        canonical: list[PodcastIdentity] = []
        for identity in ordered:
            match = next((head for head in canonical if same_show(head, identity)), None)
            if match is None:
                canonical.append(identity)
            else:
                aliases[identity.podcast_id] = match.podcast_id
    return aliases
