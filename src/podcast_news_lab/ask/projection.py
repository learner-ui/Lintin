"""Pure citation and grounded-answer projections for Ask responses."""

from __future__ import annotations

import re
from typing import Any

from podcast_news_lab.presentation import truncate_text
from podcast_news_lab.search.contracts import TranscriptCandidate


def retrieval_candidate_citation(candidate: TranscriptCandidate) -> dict[str, Any]:
    return {
        "chunk_id": candidate.chunk_id,
        "episode_id": candidate.episode_id,
        "episode_title": candidate.episode_title,
        "podcast_title": candidate.podcast_title,
        "podcast_image_url": candidate.podcast_image_url,
        "start_seconds": candidate.start_seconds,
        "end_seconds": candidate.end_seconds,
        "speaker": candidate.speaker,
        "text": candidate.text,
        "source_layer": candidate.source_layer,
        "relevance_score": round(candidate.final_score * 1_000_000),
    }


def grounded_extractive_answer(
    question: str,
    citations: list[dict[str, Any]],
    terms: list[str],
) -> str:
    """Select source sentences without paraphrasing or introducing new facts."""
    if not citations:
        return "当前逐字稿中没有找到足够相关的原文。可以换一个更具体的关键词。"
    candidates: list[tuple[float, int, int, str]] = []
    wants_reason = "为什么" in question or "原因" in question
    wants_number = any(token in question for token in ("多少", "价格", "金额", "比例", "日期"))
    wants_price = any(token in question for token in ("价格", "多少钱", "月费", "售价"))
    for citation_index, citation in enumerate(citations[:3]):
        text = str(citation.get("text") or "")
        sentences = [
            sentence.strip()
            for sentence in re.findall(r"[^。！？!?]+[。！？!?]?", text)
            if sentence.strip()
        ]
        for sentence_index, sentence in enumerate(sentences):
            if sentence.endswith(("？", "?")):
                continue
            score = sum(
                min(sentence.lower().count(term.lower()), 2) * max(2, len(term))
                for term in terms
                if term
            )
            if wants_reason and any(
                marker in sentence
                for marker in ("因为", "原因", "为了", "从而", "因此", "融资", "目的")
            ):
                score += 8
            if wants_number and re.search(r"\d", sentence):
                score += 8
            if wants_price and any(
                marker in sentence
                for marker in ("月费", "价格", "售价", "美元", "元起", "每月", "每个月")
            ):
                score += 10
            score += max(0, 3 - citation_index)
            candidates.append((float(score), citation_index, sentence_index, sentence))
    candidates.sort(key=lambda item: (-item[0], item[1], item[2]))
    selected: list[tuple[int, int, str]] = []
    seen: set[str] = set()
    for score, citation_index, sentence_index, sentence in candidates:
        if sentence in seen or (score <= 0 and selected):
            continue
        selected.append((citation_index, sentence_index, sentence))
        seen.add(sentence)
        if len(selected) >= 3 or sum(len(item[2]) for item in selected) >= 360:
            break
    selected.sort(key=lambda item: (item[0], item[1]))
    answer = "".join(item[2] for item in selected)
    return "逐字稿显示：" + truncate_text(answer, 420)
