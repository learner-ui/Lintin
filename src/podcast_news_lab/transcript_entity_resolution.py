from __future__ import annotations

import json
import re
import shutil
import subprocess
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Any
from urllib.parse import urlsplit

from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate

_URL_OR_EMAIL = re.compile(r"https?://\S+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b", re.IGNORECASE)
_CJK_ONLY = re.compile(r"^[\u3400-\u4dbf\u4e00-\u9fff]+$")
_LATIN_ALIAS = re.compile(r"\b[A-Za-z][A-Za-z0-9]*(?:[ .'-]+[A-Za-z0-9]+){0,3}\b")
_CJK_ALIAS = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]{2,8}")
_RESULT_SEPARATOR = re.compile(r"\n\s*---\s*\n")
_TRUSTED_DOMAIN_SUFFIXES = (
    "apple.com",
    "bytedance.com",
    "github.com",
    "google.com",
    "huggingface.co",
    "microsoft.com",
    "nvidia.com",
    "openai.com",
    "sephora.cn",
    "volcengine.com",
    "wikipedia.org",
)


@dataclass(frozen=True)
class EntitySearchResult:
    title: str
    url: str
    excerpt: str


EntitySearch = Callable[[str, int], Sequence[EntitySearchResult]]


def _safe_excerpt(value: str, limit: int = 800) -> str:
    return re.sub(r"\s+", " ", value).strip()[:limit]


def parse_exa_mcporter_output(value: str) -> list[EntitySearchResult]:
    """Parse bounded Exa text blocks returned by mcporter's JSON envelope."""

    payload = json.loads(value)
    content = payload.get("content", []) if isinstance(payload, dict) else []
    text = "\n".join(
        str(item.get("text") or "")
        for item in content
        if isinstance(item, dict) and item.get("type") == "text"
    )
    results: list[EntitySearchResult] = []
    for block in _RESULT_SEPARATOR.split(text):
        title_match = re.search(r"(?:^|\n)Title:\s*(.+)", block)
        url_match = re.search(r"(?:^|\n)URL:\s*(\S+)", block)
        if title_match is None or url_match is None:
            continue
        url = url_match.group(1).strip()
        parsed = urlsplit(url)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            continue
        highlights = block.split("Highlights:\n", 1)[1] if "Highlights:\n" in block else ""
        results.append(
            EntitySearchResult(
                title=_safe_excerpt(title_match.group(1), 240),
                url=url[:1000],
                excerpt=_safe_excerpt(highlights),
            )
        )
    return results


class ExaMcporterEntitySearch:
    """Use the user's existing local Exa MCP route for short entity queries only."""

    def __init__(self, *, executable: str | None = None, timeout_seconds: float = 20.0) -> None:
        self.executable = executable or shutil.which("mcporter") or ""
        self.timeout_seconds = timeout_seconds

    def search(self, query: str, limit: int = 5) -> list[EntitySearchResult]:
        if not self.executable:
            raise RuntimeError("mcporter is unavailable")
        cleaned = _safe_excerpt(_URL_OR_EMAIL.sub("", query), 240)
        if not cleaned:
            return []
        bounded_limit = max(1, min(int(limit), 5))
        command = [
            self.executable,
            "call",
            "exa.web_search_exa",
            "--args",
            json.dumps({"query": cleaned, "numResults": bounded_limit}, ensure_ascii=False),
            "--output",
            "json",
            "--timeout",
            str(round(self.timeout_seconds * 1000)),
            "--no-oauth",
        ]
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            check=False,
            timeout=self.timeout_seconds + 2,
        )
        if completed.returncode != 0:
            detail = _safe_excerpt(completed.stderr or completed.stdout, 240)
            raise RuntimeError(detail or "Exa entity search failed")
        return parse_exa_mcporter_output(completed.stdout)


def _compact(value: str) -> str:
    return re.sub(r"[^0-9a-z\u3400-\u4dbf\u4e00-\u9fff]+", "", value.casefold())


def _trusted_domain(url: str) -> bool:
    host = (urlsplit(url).hostname or "").casefold()
    return any(host == suffix or host.endswith(f".{suffix}") for suffix in _TRUSTED_DOMAIN_SUFFIXES)


def _plausible_alias(source: str, target: str) -> bool:
    source_compact = _compact(source)
    target_compact = _compact(target)
    if not source_compact or not target_compact:
        return False
    if _CJK_ONLY.fullmatch(source_compact) and _CJK_ONLY.fullmatch(target_compact):
        # Chinese ASR homophones often share only a stable suffix (e.g.
        # 思富兰 -> 丝芙兰). Web evidence still gates the actual replacement.
        shared = sum(
            left == right for left, right in zip(source_compact, target_compact, strict=False)
        )
        if len(source_compact) == len(target_compact) and len(source_compact) <= 8:
            return shared >= 1
    ratio = SequenceMatcher(None, source_compact, target_compact, autojunk=False).ratio()
    threshold = 0.42 if min(len(source_compact), len(target_compact)) <= 3 else 0.5
    return ratio >= threshold and len(target_compact) <= max(80, len(source_compact) * 4)


def _query_for_candidate(candidate: Mapping[str, Any], segment_text: str) -> str:
    source = _safe_excerpt(str(candidate.get("source_text") or ""), 80)
    target = _safe_excerpt(str(candidate.get("candidate_text") or ""), 80)
    hint = _safe_excerpt(str(candidate.get("context_hint") or ""), 80)
    context = _safe_excerpt(_URL_OR_EMAIL.sub("", segment_text), 140)
    return " ".join(part for part in (source, target, hint or context) if part)[:240]


def _query_without_model_target(candidate: Mapping[str, Any], segment_text: str) -> str:
    source = _safe_excerpt(str(candidate.get("source_text") or ""), 80)
    hint = _safe_excerpt(str(candidate.get("context_hint") or ""), 80)
    context = _safe_excerpt(_URL_OR_EMAIL.sub("", segment_text), 140)
    return " ".join(part for part in (source, hint, context) if part)[:240]


def _search_aliases(results: Sequence[EntitySearchResult]) -> list[str]:
    aliases: list[str] = []
    seen: set[str] = set()
    for result in results:
        for match in (*_LATIN_ALIAS.findall(result.title), *_LATIN_ALIAS.findall(result.excerpt)):
            value = normalize_cleanup_candidate(match)
            key = value.casefold()
            if (
                len(_compact(value)) >= 3
                and (value[:1].isupper() or value[:1].isdigit())
                and key not in seen
            ):
                seen.add(key)
                aliases.append(value)
        for match in (*_CJK_ALIAS.findall(result.title), *_CJK_ALIAS.findall(result.excerpt)):
            value = normalize_cleanup_candidate(match)
            if value not in seen:
                seen.add(value)
                aliases.append(value)
    return aliases


def _infer_alias_from_results(
    source: str,
    results: Sequence[EntitySearchResult],
) -> str:
    source_compact = _compact(source)
    ranked: list[tuple[int, int, float, str]] = []
    for alias in _search_aliases(results):
        if not any(char.isdigit() for char in source):
            alias = re.sub(r"\s+\d+(?:\.\d+)*$", "", alias).strip()
        if _compact(alias) == source_compact or not _plausible_alias(source, alias):
            continue
        title_hits = sum(
            bool(source_compact and _compact(alias) in _compact(item.title))
            for item in results
        )
        trusted_hits = sum(
            _trusted_domain(item.url)
            for item in results
            if _compact(alias) in _compact(f"{item.title} {item.excerpt}")
        )
        ratio = SequenceMatcher(None, source_compact, _compact(alias), autojunk=False).ratio()
        ranked.append((title_hits, trusted_hits, ratio, alias))
    if not ranked:
        return ""
    ranked.sort(key=lambda item: (item[0], item[1], item[2], -len(item[3])), reverse=True)
    return ranked[0][3]


def resolve_entity_candidates(
    candidates: Sequence[Mapping[str, Any]],
    *,
    segment_text_by_id: Mapping[str, str],
    search: EntitySearch,
    context_terms: Sequence[str] = (),
    max_queries: int = 12,
) -> list[dict[str, Any]]:
    """Resolve model-proposed aliases without feeding untrusted web text back to the LLM.

    Exact episode metadata is stronger than a network lookup for names that are
    already present in the source record (for example a podcast author).  Those
    candidates are accepted locally so a temporary search outage cannot leave a
    known author or show name in its ASR spelling.
    """

    normalized_context = {
        normalize_cleanup_candidate(str(term)).casefold()
        for term in context_terms
        if str(term).strip()
    }

    decisions: list[dict[str, Any]] = []
    for candidate in list(candidates)[: max(0, max_queries)]:
        segment_id = str(candidate.get("segment_id") or "")
        source = normalize_cleanup_candidate(str(candidate.get("source_text") or ""))
        target = normalize_cleanup_candidate(str(candidate.get("candidate_text") or ""))
        segment_text = normalize_cleanup_candidate(segment_text_by_id.get(segment_id, ""))
        confidence = float(candidate.get("confidence") or 0)
        base = {
            "segment_id": segment_id,
            "source_text": source,
            "target_text": target,
            "candidate_confidence": confidence,
            "status": "rejected",
            "reason": "candidate failed local validation",
            "query": "",
            "sources": [],
        }
        if confidence < 0.72 or not source or source not in segment_text:
            decisions.append(base)
            continue
        if target and target.casefold() in normalized_context:
            base["target_text"] = target
            base["status"] = "accepted_context"
            base["reason"] = "candidate exactly matches episode metadata context"
            base["confidence"] = min(0.99, max(confidence, 0.9))
            decisions.append(base)
            continue
        query = _query_for_candidate(candidate, segment_text)
        base["query"] = query
        try:
            results = list(search(query, 5))
        except Exception as exc:  # noqa: BLE001 - network evidence must fail closed
            base["status"] = "search_failed"
            base["reason"] = _safe_excerpt(str(exc), 240) or "entity search failed"
            decisions.append(base)
            continue
        if not results and target:
            fallback_query = _query_without_model_target(candidate, segment_text)
            if fallback_query and fallback_query != query:
                try:
                    results = list(search(fallback_query, 5))
                    base["query"] = fallback_query
                except Exception as exc:  # noqa: BLE001 - network evidence must fail closed
                    base["status"] = "search_failed"
                    base["reason"] = _safe_excerpt(str(exc), 240) or "entity search failed"
                    decisions.append(base)
                    continue
        target_supported = bool(
            target
            and any(
                _compact(target) in _compact(f"{item.title} {item.excerpt}")
                for item in results
            )
        )
        if target and results and not target_supported:
            inferred = _infer_alias_from_results(source, results)
            if inferred and _compact(inferred) != _compact(target):
                target = inferred
                base["target_text"] = target
        if not target:
            target = normalize_cleanup_candidate(_infer_alias_from_results(source, results))
            base["target_text"] = target
        if not target or not _plausible_alias(source, target):
            base["reason"] = "web results did not yield a plausible canonical alias"
            decisions.append(base)
            continue
        target_compact = _compact(target)
        matching = [
            item
            for item in results
            if target_compact and target_compact in _compact(f"{item.title} {item.excerpt}")
        ]
        title_matching = [item for item in matching if target_compact in _compact(item.title)]
        trusted_matching = [item for item in matching if _trusted_domain(item.url)]
        distinct_domains = {
            (urlsplit(item.url).hostname or "").casefold()
            for item in matching
            if urlsplit(item.url).hostname
        }
        accepted = bool(title_matching) and (
            bool(trusted_matching) or len(distinct_domains) >= 2
        )
        evidence = (trusted_matching + title_matching + matching)[:4]
        deduped: list[EntitySearchResult] = []
        seen_urls: set[str] = set()
        for item in evidence:
            if item.url in seen_urls:
                continue
            seen_urls.add(item.url)
            deduped.append(item)
        base["sources"] = [
            {"title": item.title, "url": item.url, "excerpt": item.excerpt}
            for item in deduped
        ]
        if accepted:
            base["status"] = "accepted"
            base["reason"] = "candidate matched trusted or independent web evidence"
            base["confidence"] = min(
                0.99,
                max(confidence, 0.9 if trusted_matching else 0.86),
            )
        else:
            base["reason"] = "web evidence did not meet the replacement threshold"
        decisions.append(base)
    return decisions


def apply_web_verified_resolutions(
    cleanup_output: Mapping[str, Any],
    decisions: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Apply only exact, web-verified source-to-target replacements to display text."""

    output = dict(cleanup_output)
    segments = [dict(item) for item in cleanup_output.get("segments", [])]
    applied: list[dict[str, Any]] = []
    accepted_aliases: dict[tuple[str, str], dict[str, Any]] = {}
    for decision in decisions:
        if decision.get("status") not in {"accepted", "accepted_context"}:
            continue
        source = normalize_cleanup_candidate(str(decision.get("source_text") or ""))
        target = normalize_cleanup_candidate(str(decision.get("target_text") or ""))
        if not source or not target or not _plausible_alias(source, target):
            continue
        accepted_aliases.setdefault(
            (source.casefold(), target.casefold()),
            dict(decision),
        )

    for decision in accepted_aliases.values():
        source = normalize_cleanup_candidate(str(decision.get("source_text") or ""))
        target = normalize_cleanup_candidate(str(decision.get("target_text") or ""))
        sources = [dict(source_item) for source_item in decision.get("sources", [])[:4]]
        for item in segments:
            current = normalize_cleanup_candidate(str(item.get("corrected_text") or ""))
            matched_sources: list[str] = []
            source_compact = _compact(source)
            if re.fullmatch(r"[a-z0-9]+", source_compact):
                separator = r"[\s._'’\-]*"
                pattern = re.compile(
                    rf"(?<![A-Za-z0-9]){separator.join(map(re.escape, source_compact))}"
                    rf"(?![A-Za-z0-9])",
                    re.IGNORECASE,
                )

                def replace_alias(
                    match: re.Match[str],
                    *,
                    matches: list[str] = matched_sources,
                    replacement: str = target,
                ) -> str:
                    matches.append(match.group(0))
                    return replacement

                corrected = pattern.sub(replace_alias, current)
            else:
                corrected = current.replace(source, target)
                if corrected != current:
                    matched_sources.append(source)
            if corrected == current:
                continue
            changes = [dict(change) for change in item.get("changes", [])]
            for matched_source in dict.fromkeys(matched_sources):
                evidence_kind = (
                    "episode_context"
                    if decision.get("status") == "accepted_context"
                    else "web_verified"
                )
                changes.append(
                    {
                        "source": matched_source,
                        "target": target,
                        "type": "entity",
                        "confidence": float(decision.get("confidence") or 0.9),
                        "evidence": evidence_kind,
                        "evidence_urls": [
                            str(source_item.get("url") or "") for source_item in sources
                        ],
                        "evidence_titles": [
                            str(source_item.get("title") or "") for source_item in sources
                        ],
                    }
                )
            item["corrected_text"] = corrected
            item["decision"] = "changed"
            item["changes"] = changes
            applied.append(dict(decision) | {"applied_segment_id": item.get("segment_id")})
    output["segments"] = segments
    output["web_evidence"] = [dict(item) for item in decisions]
    output["applied_web_resolutions"] = applied
    return output
