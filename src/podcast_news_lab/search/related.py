"""Deterministic, local-only ranking for the episode footer recommendation rail."""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from html import unescape
from typing import Any

_GENERIC_TERMS = frozenset(
    {
        "本期",
        "节目",
        "今天",
        "我们",
        "这期",
        "这个",
        "其中",
        "以及",
        "进行",
        "相关",
        "如何",
        "什么",
        "为什么",
        "发展",
        "之后",
        "一个",
        "起来",
        "现在",
        "可以",
        "继续",
        "关于",
        "主要",
        "不是",
        "他们",
        "对于",
        "这些",
        "那么",
        "时候",
        "越来越",
        "可能",
        "通过",
        "看到",
        "方面",
        "内容",
        "介绍",
        "讨论",
        "发生",
        "目前",
        "需要",
        "还有",
        "怎样",
        "到底",
        "是什么",
        "感谢",
        "提供",
        "信息",
        "支持",
        "我们会",
        "本期节目",
        "工程",
        "生产",
        "制造",
        "合作",
        "产品",
        "定义",
        "行业",
        "技术",
        "分工",
        "渠道",
        "业务",
        "模式",
        "经验",
        "中心",
    }
)
_QUESTION_FRAGMENTS = (
    "到底",
    "底是",
    "是什",
    "是怎",
    "为什",
    "究竟",
    "是什么",
    "为什么",
    "为何",
    "怎么",
    "如何",
    "哪种",
    "很难说",
)
_BROAD_TERM_FRAGMENTS = (
    "渠道",
    "工程",
    "生产",
    "制造",
    "合作",
    "产品",
    "定义",
    "行业",
    "技术",
    "分工",
    "业务",
    "模式",
    "经验",
    "中心",
    "新闻",
    "经济",
    "周刊",
    "证券",
    "财经",
    "品牌",
    "独立",
    "完成",
    "购买",
    "车型",
    "供应",
    "驾驶",
    "自动",
    "门店",
    "直播",
    "方式",
    "阶段",
)
_NOISE_PATTERN = re.compile(
    "|".join(re.escape(term) for term in (*_QUESTION_FRAGMENTS, *_BROAD_TERM_FRAGMENTS))
)


@dataclass(frozen=True)
class RelatedEpisodeScore:
    """A ranked episode id plus the evidence used to rank it."""

    episode_id: int
    score: float
    title_hits: tuple[str, ...]
    description_hits: tuple[str, ...]


def _strip_markup(value: object) -> str:
    text = re.sub(r"<[^>]+>", " ", unescape(str(value or "")))
    return " ".join(text.split())


def _topic_excerpt(value: object) -> str:
    plain = _strip_markup(value)
    parts = [part.strip() for part in plain.split("————") if part.strip()]
    # The first divider in rich show notes commonly separates sponsor/credit
    # copy from the episode's editorial introduction. Use that introduction
    # when available, otherwise fall back to the first 5000 characters.
    return parts[1] if len(parts) >= 2 else plain[:5000]


def _is_noise(term: str) -> bool:
    return term in _GENERIC_TERMS or _NOISE_PATTERN.search(term) is not None


def _terms(value: object, *, include_long_phrases: bool = True) -> tuple[str, ...]:
    """Return stable Chinese n-grams and Latin tokens, excluding boilerplate."""

    text = _strip_markup(value)
    found: list[str] = []
    for token in re.findall(r"[A-Za-z][A-Za-z0-9.+-]{2,30}|[\u4e00-\u9fff]{2,}", text):
        if token[0].isascii():
            found.append(token.casefold())
            continue
        run = token
        if include_long_phrases and len(run) <= 8 and not _is_noise(run):
            found.append(run)
        for size in (4, 3, 2) if include_long_phrases else (3, 2):
            for index in range(len(run) - size + 1):
                term = run[index : index + size]
                if _is_noise(term):
                    continue
                found.append(term)
    return tuple(found)


@lru_cache(maxsize=8192)
def _cached_title_terms(title: str) -> frozenset[str]:
    return frozenset(_terms(title))


def _title_terms(value: object) -> frozenset[str]:
    title = str(value or "")
    # Bound retained title data even for malformed RSS metadata.
    return _cached_title_terms(title) if len(title) <= 4096 else frozenset(_terms(title))


def _description_hits(
    description: str,
    latin_terms: set[str],
    cjk_terms: set[str],
    patterns: Sequence[re.Pattern[str]],
) -> set[str]:
    hits = (
        latin_terms.intersection(re.findall(r"[A-Za-z][A-Za-z0-9.+-]{2,30}", description))
        if latin_terms
        else set()
    )
    # A short vocabulary is cheaper to check literally; avoid building all
    # excerpt n-grams for a target with only a handful of relevant terms.
    if len(cjk_terms) <= 32:
        return hits | {term for term in cjk_terms if term in description}
    for pattern in patterns:
        hits.update(cjk_terms.intersection(pattern.findall(description)))
    return hits


def rank_related_episodes(
    target: Mapping[str, Any],
    candidates: Sequence[Mapping[str, Any]],
    *,
    limit: int = 8,
) -> tuple[RelatedEpisodeScore, ...]:
    """Rank local-library candidates without claiming a private recommendation model.

    Same-podcast episodes are preferred by an explicit deterministic bonus. Cross-
    podcast candidates require at least one title hit or two independent
    description hits. The caller owns the SQL scope and can then fetch the
    selected rows in one query.
    """

    if limit < 1:
        return ()
    target_title_terms = set(_terms(target.get("title")))
    target_body_terms = _terms(
        _topic_excerpt(target.get("description")),
        include_long_phrases=False,
    )
    target_body_frequency = Counter(target_body_terms)
    target_terms = target_title_terms | {
        term for term, frequency in target_body_frequency.items() if frequency >= 2
    }
    if not target_terms:
        return ()

    latin_target_terms = {term for term in target_terms if term[:1].isascii()}
    cjk_description_terms = {
        term for term in target_terms if not term[:1].isascii() and len(term) in {2, 3}
    }
    # Scan each excerpt twice, independent of the target vocabulary size.
    # Lookahead keeps overlaps; separate lengths keep both prefix matches.
    description_patterns = [
        re.compile(r"(?=([\u4e00-\u9fff]{" + str(size) + r"}))")
        for size in (2, 3)
        if any(len(term) == size for term in cjk_description_terms)
    ]
    candidate_tokens: list[tuple[Mapping[str, Any], frozenset[str], set[str]]] = []
    document_frequency: Counter[str] = Counter()
    for candidate in candidates:
        # Only target terms can affect document frequency or the final score.
        # Tokenizing every n-gram in every library description made one episode
        # open scale with the complete corpus even though almost all generated
        # terms were immediately discarded. Keep exact title token semantics,
        # then scan descriptions only for the bounded target vocabulary.
        title_terms = _title_terms(candidate.get("title")) & target_terms
        description = _topic_excerpt(candidate.get("description")).casefold()
        description_terms = _description_hits(
            description, latin_target_terms, cjk_description_terms, description_patterns
        )
        candidate_tokens.append((candidate, title_terms, description_terms))
        document_frequency.update(title_terms | description_terms)

    # Terms repeated throughout the library are usually RSS boilerplate. Keep
    # rare title/body terms, while preserving all terms explicitly present in
    # the target title.
    max_document_frequency = max(40, len(candidates) // 12)
    useful_terms = {
        term
        for term in target_terms
        if term in target_title_terms or document_frequency[term] <= max_document_frequency
    }
    ranked: list[RelatedEpisodeScore] = []
    target_podcast_id = target.get("podcast_id")
    for candidate, title_terms, description_terms in candidate_tokens:
        title_hits = tuple(sorted(useful_terms & title_terms, key=lambda item: (-len(item), item)))
        description_hits = tuple(
            sorted(
                (useful_terms & description_terms) - set(title_hits),
                key=lambda item: (-len(item), item),
            )
        )
        same_podcast = candidate.get("podcast_id") == target_podcast_id
        if not title_hits and not same_podcast:
            continue
        if not title_hits and len(description_hits) < 2:
            continue
        score = 0.0
        for term in title_hits:
            score += (30.0 if term in target_title_terms else 8.0) * math.log(
                1.0 + (len(candidates) + 1) / (document_frequency[term] + 1)
            )
        for term in description_hits:
            score += 2.0 * math.log(1.0 + (len(candidates) + 1) / (document_frequency[term] + 1))
        if same_podcast:
            score += 250.0
        ranked.append(
            RelatedEpisodeScore(
                episode_id=int(candidate["id"]),
                score=score,
                title_hits=title_hits,
                description_hits=description_hits,
            )
        )
    ranked.sort(key=lambda item: item.episode_id, reverse=True)
    ranked.sort(key=lambda item: item.score, reverse=True)
    return tuple(ranked[:limit])


__all__ = ["RelatedEpisodeScore", "rank_related_episodes"]
