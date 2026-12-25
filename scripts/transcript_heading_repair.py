"""Pure candidate and decision logic for spoken-heading repair.

The mutable audio, coverage and CLI workflow stays in the legacy script; this
module contains deterministic rules that are safe to test without ASR calls.
"""

from __future__ import annotations

import difflib
import re
from dataclasses import dataclass
from typing import Any

try:
    from transcript_readability import (
        boundary_map,
        content_key,
        content_positions,
        normalize_typographic_spacing,
    )
except ModuleNotFoundError:
    from scripts.transcript_readability import (
        boundary_map,
        content_key,
        content_positions,
        normalize_typographic_spacing,
    )

BODY_MARKER = "## 逐字稿"
POLICY_VERSION = "spoken-heading-transition-coverage-v2"
SOURCE_OR_DATE_START = re.compile(
    r"^(?:根据|据|当地时间|最近|不久之前|本周|上周|今年|昨日|今天|日前|"
    r"路透社|彭博|财新|界面新闻|《|"
    r"(?:\d{1,4}|[一二三四五六七八九十]{1,4})月)"
)
HEADLINE_ACTION = re.compile(
    r"(?:发布|推出|收购|合并|下滑|增长|上涨|下降|回应|暂停|上线|获批|"
    r"涨价|降价|裁员|融资|合作|开店|关闭|调整|出售|投资|招聘|备案|"
    r"被罚|批准|调查|突破|超越|成立|拆分|禁言|拓展|进入|加速|创新高|"
    r"拉动|带火|转亏|增收不增利|接近)"
)
STRUCTURAL_HEADING = re.compile(
    r"^(?:原因|难题|挑战|问题|风险|趋势|变化|优势|机会)之"
    r"[一二三四五六七八九十]"
)
KNOWN_HALLUCINATION = (
    "请不吝点赞",
    "字幕志愿者",
    "支持明镜与点点栏目",
)
TRIM_PUNCTUATION = " \t\r\n,，.。!！?？;；:：、"


@dataclass(frozen=True)
class TransitionCandidate:
    segment_index: int
    gap_start_seconds: float
    gap_end_seconds: float
    gap_seconds: float
    previous_text: str
    next_text: str

    @property
    def candidate_id(self) -> str:
        start_ms = round(self.gap_start_seconds * 1000)
        end_ms = round(self.gap_end_seconds * 1000)
        return f"segment-{self.segment_index}-{start_ms}-{end_ms}"


def normalize_for_comparison(text: str) -> str:
    return content_key(text).lower()


def select_transition_candidates(
    segments: list[dict[str, Any]],
    *,
    min_gap_seconds: float = 1.5,
    max_gap_seconds: float = 8.0,
) -> list[TransitionCandidate]:
    candidates = []
    for index, (previous, following) in enumerate(zip(segments, segments[1:], strict=False)):
        gap_start = float(previous.get("end_seconds", 0.0))
        gap_end = float(following.get("start_seconds", 0.0))
        gap = gap_end - gap_start
        next_text = str(following.get("text") or "")
        if min_gap_seconds <= gap <= max_gap_seconds and SOURCE_OR_DATE_START.match(
            normalize_for_comparison(next_text)
        ):
            candidates.append(
                TransitionCandidate(
                    segment_index=index,
                    gap_start_seconds=gap_start,
                    gap_end_seconds=gap_end,
                    gap_seconds=gap,
                    previous_text=str(previous.get("text") or ""),
                    next_text=next_text,
                )
            )
    return candidates


def text_inside_gap(
    window: dict[str, Any],
    candidate: TransitionCandidate,
) -> str:
    selected = []
    for segment in window.get("segments", []):
        start = float(segment.get("start_seconds", 0.0))
        end = float(segment.get("end_seconds", 0.0))
        midpoint = (start + end) / 2
        if candidate.gap_start_seconds <= midpoint <= candidate.gap_end_seconds:
            text = str(segment.get("text") or "").strip()
            if text:
                selected.append(text)
    gap_text = "".join(selected).strip(TRIM_PUNCTUATION)
    gap_key = normalize_for_comparison(gap_text)
    if not gap_key:
        return ""
    for boundary_text in (candidate.previous_text, candidate.next_text):
        boundary_key = normalize_for_comparison(boundary_text)
        if (
            boundary_key
            and difflib.SequenceMatcher(
                a=gap_key,
                b=boundary_key,
                autojunk=False,
            ).ratio()
            >= 0.82
        ):
            return ""
    return gap_text


def heading_text_is_plausible(text: str) -> bool:
    compact = normalize_for_comparison(text)
    date_led_headline = bool(re.match(r"^\d{1,2}月", compact) and HEADLINE_ACTION.search(compact))
    headline_shape = bool(HEADLINE_ACTION.search(compact) or STRUCTURAL_HEADING.match(compact))
    return bool(
        4 <= len(compact) <= 64
        and (not SOURCE_OR_DATE_START.match(compact) or date_led_headline)
        and headline_shape
        and not compact.startswith(
            ("欢迎来到", "今天的声动早咖啡就到这里", "今天的生动早咖啡就到这里")
        )
        and not any(marker in compact for marker in KNOWN_HALLUCINATION)
    )


def classify_candidate(
    *,
    first: dict[str, Any],
    second: dict[str, Any] | None,
    third: dict[str, Any] | None = None,
    fourth: dict[str, Any] | None = None,
    corrected_text: str,
) -> tuple[str, str | None, float | None]:
    decoded = [first, second, third, fourth]
    texts = [
        str(item.get("gap_text") or "").strip(TRIM_PUNCTUATION)
        for item in decoded
        if item is not None
    ]
    corrected_key = normalize_for_comparison(corrected_text)
    for text in texts:
        key = normalize_for_comparison(text)
        if key and key in corrected_key:
            return "covered_existing", text, None
    if second is None:
        return "second_decode_required", texts[0] or None, None

    nonempty = [(text, normalize_for_comparison(text)) for text in texts if text]
    if not nonempty:
        return "no_spoken_heading", None, 1.0

    pairs = []
    for left_index, (left_text, left_key) in enumerate(nonempty):
        for right_text, right_key in nonempty[left_index + 1 :]:
            similarity = difflib.SequenceMatcher(
                a=left_key,
                b=right_key,
                autojunk=False,
            ).ratio()
            pairs.append((similarity, left_text, left_key, right_text, right_key))
    if not pairs:
        return "needs_audio_review", nonempty[0][0], 0.0
    best = max(pairs, key=lambda item: item[0])
    similarity, left_text, left_key, right_text, right_key = best
    minimum_similarity = 0.78 if third is not None or fourth is not None else 0.82
    if (
        similarity >= minimum_similarity
        and heading_text_is_plausible(left_text)
        and heading_text_is_plausible(right_text)
    ):

        def support_score(text: str, key: str) -> tuple[int, int]:
            match = difflib.SequenceMatcher(
                a=key,
                b=corrected_key,
                autojunk=False,
            ).find_longest_match()
            return match.size, len(key)

        chosen = max(
            ((left_text, left_key), (right_text, right_key)),
            key=lambda item: support_score(*item),
        )[0]
        return "confirmed_missing", chosen, similarity
    return "needs_audio_review", nonempty[0][0], similarity


def raw_boundary_for_candidate(
    raw_segments: list[dict[str, Any]],
    candidate: TransitionCandidate,
    corrected_body: str,
) -> int:
    raw_keys = [
        normalize_for_comparison(str(segment.get("text") or "")) for segment in raw_segments
    ]
    source = "".join(raw_keys)
    boundary = sum(len(key) for key in raw_keys[: candidate.segment_index + 1])
    target = normalize_for_comparison(corrected_body)
    mapped = boundary_map(source, target, [boundary])[0]
    positions = content_positions(corrected_body)
    if not positions:
        raise ValueError("corrected transcript body has no content")
    if mapped >= len(positions):
        return len(corrected_body)
    return positions[mapped]


def insert_spoken_heading(
    corrected_text: str,
    raw_segments: list[dict[str, Any]],
    candidate: TransitionCandidate,
    heading: str,
) -> tuple[str, bool]:
    normalized_heading = normalize_for_comparison(heading)
    if not normalized_heading:
        raise ValueError("empty heading")
    if normalized_heading in normalize_for_comparison(corrected_text):
        return corrected_text, False
    if BODY_MARKER not in corrected_text:
        raise ValueError(f"missing {BODY_MARKER!r}")

    prefix, body = corrected_text.split(BODY_MARKER, 1)
    insertion_at = raw_boundary_for_candidate(raw_segments, candidate, body)
    left = body[:insertion_at].rstrip()
    right = body[insertion_at:].lstrip()
    if left:
        if left[-1] in "，；：":
            left = left[:-1] + "。"
        elif left[-1] not in "。！？":
            left += "。"
    clean_heading = normalize_typographic_spacing(heading.strip(TRIM_PUNCTUATION))
    repaired_body = f"{left}\n\n### {clean_heading}\n\n{right}".strip()
    return f"{prefix.rstrip()}\n\n{BODY_MARKER}\n\n{repaired_body}\n", True


def candidate_from_report(item: dict[str, Any]) -> TransitionCandidate:
    return TransitionCandidate(
        segment_index=int(item["segment_index"]),
        gap_start_seconds=float(item["gap_start_seconds"]),
        gap_end_seconds=float(item["gap_end_seconds"]),
        gap_seconds=float(item["gap_seconds"]),
        previous_text=str(item["previous_text"]),
        next_text=str(item["next_text"]),
    )


def result_counts(results: list[dict[str, Any]]) -> dict[str, int]:
    return {
        "candidates": len(results),
        "covered_existing": sum(item["decision"] == "covered_existing" for item in results),
        "no_spoken_heading": sum(item["decision"] == "no_spoken_heading" for item in results),
        "confirmed_missing": sum(item["decision"] == "confirmed_missing" for item in results),
        "restored": sum(item["decision"] == "restored" for item in results),
        "unresolved": sum(item["decision"] == "needs_audio_review" for item in results),
        "heading_text_review_pending": sum(
            item["decision"] == "restored"
            and (item.get("heading_text_review") or {}).get("status")
            not in {"approved", "replaced"}
            for item in results
        ),
    }


def report_gate(results: list[dict[str, Any]]) -> str:
    counts = result_counts(results)
    if counts["unresolved"]:
        return "NEEDS_AUDIO_REVIEW"
    if counts["heading_text_review_pending"]:
        return "NEEDS_HEADING_TEXT_REVIEW"
    return "PASS"
