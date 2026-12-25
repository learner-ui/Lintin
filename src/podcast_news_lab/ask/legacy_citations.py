"""Legacy corrected-transcript citation retrieval for Ask and Episode Chat.

The service orchestrates compatibility retrieval and corrected transcript files.
SQLite reads live in `LegacyCitationStore` and deterministic matching/ranking
rules live in `legacy_citation_projection`.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from podcast_news_lab.ask.legacy_citation_projection import (
    build_corrected_windows,
    filter_ranked_section_citations,
    project_corrected_sections,
    rank_expanded_citations,
    select_sparse_context_rows,
)
from podcast_news_lab.ask.legacy_citation_store import LegacyCitationStore


class LegacyCitationService:
    def __init__(
        self,
        store: LegacyCitationStore,
        *,
        corrected_path: Callable[[int], Path | None],
        extract_outline: Callable[[int, list[dict[str, Any]]], list[dict[str, Any]]],
        parse_markdown_sections: Callable[[str], tuple[str, list[dict[str, Any]]]],
        truncate_text: Callable[[str, int], str],
    ) -> None:
        self.store = store
        self.corrected_path = corrected_path
        self.extract_outline = extract_outline
        self.parse_markdown_sections = parse_markdown_sections
        self.truncate_text = truncate_text

    def search_segments(
        self,
        query: str,
        limit: int,
        episode_id: int | None = None,
    ) -> list[dict[str, Any]]:
        return self.store.search_segments(query, limit, episode_id)

    def expand_and_rank_citations(
        self,
        seeds: list[dict[str, Any]],
        score_terms: list[str],
        limit: int,
        anchor_terms: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        contexts: list[dict[str, Any]] = []
        seen_windows: set[tuple[int, int]] = set()
        seen_corrected_windows: set[tuple[int, float]] = set()
        corrected_cache: dict[int, list[dict[str, Any]]] = {}

        def corrected_windows(episode_id: int) -> list[dict[str, Any]]:
            if episode_id in corrected_cache:
                return corrected_cache[episode_id]
            path = self.corrected_path(episode_id)
            if path is None:
                corrected_cache[episode_id] = []
                return []
            try:
                markdown = path.read_text(encoding="utf-8")
            except OSError:
                corrected_cache[episode_id] = []
                return []
            _, sections = self.parse_markdown_sections(markdown)
            outline = self.extract_outline(episode_id, sections)
            windows = build_corrected_windows(sections, outline)
            corrected_cache[episode_id] = windows
            return windows

        for seed in seeds:
            episode_id = int(seed["episode_id"])
            bucket = int(float(seed["start_seconds"]) // 20)
            window_key = (episode_id, bucket)
            if window_key in seen_windows:
                continue
            seen_windows.add(window_key)
            rows = self.store.segment_window(
                episode_id,
                window_start=max(0.0, bucket * 20.0 - 10.0),
                window_end=bucket * 20.0 + 40.0,
            )
            if not rows:
                continue
            context_text = "".join(str(row["text"]).strip() for row in rows)
            display_text = context_text
            display_start = float(rows[0]["start_seconds"])
            display_end = float(rows[-1]["end_seconds"])
            seed_time = float(seed["start_seconds"])
            for window in corrected_windows(episode_id):
                if seed_time < float(window["start"]):
                    continue
                if window["end"] is not None and seed_time >= float(window["end"]):
                    continue
                corrected_key = (episode_id, float(window["start"]))
                if corrected_key in seen_corrected_windows:
                    display_text = ""
                    break
                seen_corrected_windows.add(corrected_key)
                display_text = str(window["text"])
                display_start = float(window["start"])
                display_end = float(window["end"]) if window["end"] is not None else display_end
                break
            if not display_text:
                continue
            haystack = f"{seed['episode_title']}{display_text}".lower()
            matched_terms = {term for term in score_terms if term.lower() in haystack}
            matched_anchors = {term for term in (anchor_terms or []) if term.lower() in haystack}
            if anchor_terms and not matched_anchors:
                continue
            if any(len(term) >= 3 for term in score_terms) and not any(
                len(term) >= 3 for term in matched_terms
            ):
                continue
            relevance = sum(min(len(term), 4) for term in matched_terms)
            relevance += 12 * len(matched_anchors)
            contexts.append(
                {
                    **seed,
                    "start_seconds": display_start,
                    "end_seconds": display_end,
                    "text": self.truncate_text(display_text, 420),
                    "relevance_score": relevance,
                    "matched_terms": sorted(
                        matched_terms,
                        key=lambda item: (-len(item), item),
                    ),
                }
            )
        return rank_expanded_citations(contexts, limit)

    def search_corrected_sections(
        self,
        score_terms: list[str],
        limit: int,
        episode_id: int | None,
        anchor_terms: list[str] | None = None,
    ) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []
        for artifact in self.store.corrected_artifacts(episode_id):
            path = Path(str(artifact["path"]))
            if not path.is_file():
                continue
            try:
                markdown = path.read_text(encoding="utf-8")
            except OSError:
                continue
            _, sections = self.parse_markdown_sections(markdown)
            outline = self.extract_outline(int(artifact["episode_id"]), sections)
            results.extend(
                project_corrected_sections(
                    artifact,
                    sections,
                    outline,
                    score_terms=score_terms,
                    anchor_terms=anchor_terms or [],
                    episode_scoped=episode_id is not None,
                    truncate_text=self.truncate_text,
                )
            )
        return filter_ranked_section_citations(results, limit)

    def episode_context_citations(self, episode_id: int, limit: int) -> list[dict[str, Any]]:
        """Return sparse, episode-only corrected context for overview questions."""
        rows = select_sparse_context_rows(self.store.episode_context_rows(episode_id), limit)
        return [
            {
                "chunk_id": int(row["chunk_id"]),
                "episode_id": int(row["episode_id"]),
                "episode_title": str(row["episode_title"]),
                "podcast_title": str(row["podcast_title"]),
                "podcast_image_url": row["podcast_image_url"],
                "start_seconds": float(row["start_seconds"]),
                "end_seconds": float(row["end_seconds"]),
                "speaker": row["speaker"],
                "text": self.truncate_text(str(row["text"]), 420),
                "source_layer": str(row["source_layer"]),
                "relevance_score": 0,
            }
            for row in rows
        ]

    def search(
        self,
        candidate_queries: list[str],
        unique_score_terms: list[str],
        episode_id: int | None,
        anchor_terms: list[str],
        limit: int,
    ) -> list[dict[str, Any]]:
        if episode_id is not None and not anchor_terms:
            return []
        results = self.search_corrected_sections(
            unique_score_terms,
            limit,
            episode_id,
            anchor_terms,
        )
        if results:
            return results
        # Episode chat must not fall back to generic two-character hits
        # (for example, "天气" matching an unrelated mention of "今天").
        if episode_id is not None:
            return []
        seeds: list[dict[str, Any]] = []
        seen: set[tuple[int, float, str]] = set()
        for candidate in dict.fromkeys(candidate_queries):
            if len(candidate.strip()) < 3:
                continue
            for citation in self.search_segments(
                candidate,
                min(30, max(10, limit * 2)),
                episode_id,
            ):
                key = (
                    int(citation["episode_id"]),
                    float(citation["start_seconds"]),
                    str(citation["text"]),
                )
                if key in seen:
                    continue
                seen.add(key)
                seeds.append(citation)
        return self.expand_and_rank_citations(
            seeds,
            unique_score_terms,
            limit,
            anchor_terms,
        )
