"""Pure matching and ranking rules for compatibility Ask citations."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from typing import Any


def normalize_for_matching(value: str) -> str:
    value = str(value or "").casefold()
    value = re.sub(
        r"(?<=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af])"
        r"\s+(?=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af])",
        "",
        value,
    )
    return re.sub(r"\s+([，。！？、；：）】》」』”’])", r"\1", value)


def contains_term(term: str, haystack: str) -> bool:
    normalized_term = normalize_for_matching(term)
    if not normalized_term:
        return False
    if normalized_term in haystack:
        return True
    if len(normalized_term) < 3 or not re.fullmatch(
        r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+",
        normalized_term,
    ):
        return False
    for offset in range(max(0, len(haystack) - len(normalized_term) + 1)):
        window = haystack[offset : offset + len(normalized_term)]
        differences = [
            index
            for index, (left, right) in enumerate(zip(window, normalized_term, strict=True))
            if left != right
        ]
        if (
            len(window) == len(normalized_term)
            and len(differences) <= 1
            and (
                len(normalized_term) > 3
                or not differences
                or differences[0] not in {0, len(normalized_term) - 1}
            )
        ):
            return True
    return False


def build_corrected_windows(
    sections: Sequence[Mapping[str, Any]],
    outline: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    start_by_title = {
        str(item["title"]): float(item["start_seconds"])
        for item in outline
        if item.get("start_seconds") is not None
    }
    known_starts = sorted(start_by_title.values())
    windows: list[dict[str, Any]] = []
    for section in sections:
        title = str(section["title"])
        start = 0.0 if title == "开场" else start_by_title.get(title)
        if start is None:
            continue
        end = next((value for value in known_starts if value > start), None)
        text = "\n".join(str(item) for item in section.get("paragraphs") or [])
        if text:
            windows.append({"start": start, "end": end, "text": text})
    return windows


def project_corrected_sections(
    artifact: Mapping[str, Any],
    sections: Sequence[Mapping[str, Any]],
    outline: Sequence[Mapping[str, Any]],
    *,
    score_terms: Sequence[str],
    anchor_terms: Sequence[str],
    episode_scoped: bool,
    truncate_text: Callable[[str, int], str],
) -> list[dict[str, Any]]:
    start_by_title = {
        str(item["title"]): float(item["start_seconds"])
        for item in outline
        if item.get("start_seconds") is not None
    }
    known_starts = sorted(start_by_title.values())
    episode_title_haystack = normalize_for_matching(str(artifact["episode_title"]))
    results: list[dict[str, Any]] = []
    for section in sections:
        section_title = str(section["title"])
        raw_paragraphs = [str(item) for item in section.get("paragraphs") or []]
        section_text = "\n".join(raw_paragraphs)
        if not section_text:
            continue
        paragraphs = [str(item).strip() for item in raw_paragraphs if str(item).strip()]
        section_haystack = normalize_for_matching(f"{section_title}{section_text}")
        section_matches = {term for term in score_terms if contains_term(term, section_haystack)}
        anchor_matches = {
            term
            for term in anchor_terms
            if contains_term(term, section_haystack) or contains_term(term, episode_title_haystack)
        }
        strong_anchor_matches = {term for term in anchor_matches if len(term) >= 3}
        if anchor_terms and not anchor_matches:
            continue
        if (
            any(len(term) >= 3 for term in score_terms)
            and not any(len(term) >= 3 for term in section_matches)
            and not strong_anchor_matches
            and not episode_scoped
        ):
            continue
        title_matches = {
            term for term in score_terms if contains_term(term, episode_title_haystack)
        }
        matched_terms = section_matches | title_matches | anchor_matches
        relevance = sum(min(len(term), 4) for term in section_matches)
        relevance += min(8, len(title_matches))
        relevance += 12 * len(anchor_matches)
        result_text = section_text
        if episode_scoped and len(section_text) > 420:
            ranked_paragraphs = sorted(
                paragraphs,
                key=lambda paragraph: (
                    -sum(
                        4
                        for term in section_matches
                        if contains_term(term, normalize_for_matching(paragraph))
                    ),
                    -sum(
                        12
                        for term in anchor_matches
                        if contains_term(term, normalize_for_matching(paragraph))
                    ),
                    -len(paragraph),
                ),
            )
            if ranked_paragraphs:
                result_text = " ".join(ranked_paragraphs[:2])
        start = 0.0 if section_title == "开场" else start_by_title.get(section_title, 0.0)
        end = next((value for value in known_starts if value > start), None)
        results.append(
            {
                "episode_id": int(artifact["episode_id"]),
                "start_seconds": start,
                "end_seconds": end,
                "text": truncate_text(result_text, 420),
                "episode_title": str(artifact["episode_title"]),
                "podcast_title": str(artifact["podcast_title"]),
                "podcast_image_url": artifact["podcast_image_url"],
                "rank": 0,
                "relevance_score": relevance,
                "matched_terms": sorted(matched_terms, key=lambda item: (-len(item), item)),
            }
        )
    return results


def filter_ranked_section_citations(
    results: Sequence[dict[str, Any]], limit: int
) -> list[dict[str, Any]]:
    ranked = sorted(
        results,
        key=lambda item: (
            -int(item["relevance_score"]),
            -int(item["episode_id"]),
            float(item["start_seconds"]),
        ),
    )
    if not ranked:
        return []
    threshold = max(6, int(int(ranked[0]["relevance_score"]) * 0.55))
    filtered: list[dict[str, Any]] = []
    per_episode: Counter[int] = Counter()
    for result in ranked:
        if int(result["relevance_score"]) < threshold:
            break
        episode_id = int(result["episode_id"])
        if per_episode[episode_id] >= 2:
            continue
        per_episode[episode_id] += 1
        filtered.append(result)
        if len(filtered) >= limit:
            break
    return filtered


def rank_expanded_citations(contexts: Sequence[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    return sorted(
        contexts,
        key=lambda item: (
            -int(item["relevance_score"]),
            float(item.get("rank") or 0),
            -int(item["episode_id"]),
            float(item["start_seconds"]),
        ),
    )[:limit]


def select_sparse_context_rows(
    rows: Sequence[Mapping[str, Any]], limit: int
) -> list[Mapping[str, Any]]:
    selected = list(rows)
    if len(selected) <= limit:
        return selected
    positions = [round(index * (len(selected) - 1) / max(1, limit - 1)) for index in range(limit)]
    return [selected[int(position)] for position in dict.fromkeys(positions)]
