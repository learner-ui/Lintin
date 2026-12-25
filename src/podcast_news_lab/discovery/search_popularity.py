"""Public podcast popularity, used only to order equally relevant search results (ADR 0002).

The list itself comes from xyzrank (``xyzrank.sync_xyzrank_popularity``). A search result
takes the play count of the listed show with the same normalized name. When several listed
shows share that name, one whose hosts overlap the result's author wins; if none does, the
name is ambiguous and the result gets no popularity.
"""

from __future__ import annotations

from collections.abc import Sequence

from podcast_news_lab.discovery.podcast_identity import normalize_text
from podcast_news_lab.discovery.popularity_store import PodcastPopularityStore


def _hosts_overlap(author: str | None, authors_text: str | None) -> bool:
    wanted = normalize_text(author)
    if not wanted:
        return False
    for host in (authors_text or "").replace("，", ",").replace("、", ",").split(","):
        host = normalize_text(host)
        if host and (host in wanted or wanted in host):
            return True
    return False


class PodcastPopularity:
    def __init__(self, store: PodcastPopularityStore) -> None:
        self.store = store

    def play_counts(self, shows: Sequence[tuple[str | None, str | None]]) -> list[float | None]:
        """Average play count per (title, author), or None when unknown or ambiguous."""
        listed = self.store.by_name(normalize_text(title) for title, _author in shows)
        counts: list[float | None] = []
        for title, author in shows:
            candidates = listed.get(normalize_text(title), [])
            hosts = [row for row in candidates if _hosts_overlap(author, row["authors"])]
            chosen = hosts or (candidates if len(candidates) == 1 else [])
            counts.append(max((float(row["avg_play_count"]) for row in chosen), default=None))
        return counts
