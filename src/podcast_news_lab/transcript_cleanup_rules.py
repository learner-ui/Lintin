"""Pure, source-preserving rules used by transcript cleanup."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any, Literal

from pypinyin import lazy_pinyin

_CJK = r"\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af"
_CJK_SPACE = re.compile(rf"([{_CJK}])\s+(?=[{_CJK}])", re.UNICODE)
_CJK_PUNCT_SPACE = re.compile(rf"([{_CJK}])\s+([，。！？、；：）】》」』”’])", re.UNICODE)
_PUNCT_CJK_SPACE = re.compile(rf"([，。！？、；：）】》」』”’])\s+(?=[{_CJK}])", re.UNICODE)
_OPEN_CJK_SPACE = re.compile(rf"([（【《「『“‘])\s+([{_CJK}])", re.UNICODE)
_SPACE_BEFORE_PUNCT = re.compile(r"\s+([，。！？、；：）】》」』”’])")
_ZH_NUMBER = "零〇一二两三四五六七八九幺十百千万亿"
_ZH_DIGITS = "零〇一二两三四五六七八九幺"
_ZH_DIGIT_VALUES = {
    "零": 0,
    "〇": 0,
    "一": 1,
    "幺": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}
_NUMERAL = rf"[{_ZH_NUMBER}0-9]+(?:[点.][{_ZH_DIGITS}0-9]+)?"
_NUMBER_BODY = (
    rf"{_NUMERAL}(?:(?:\s*[十百千万亿])(?:\s*{_NUMERAL})?"
    rf"|(?<=[十百千万亿])\s+{_NUMERAL})*"
)
# Match the whole expression, including decimal scales and spoken change.
# Otherwise 二十点九九万 becomes two replacements: 20.99 + 1万.
_NUMBER_TOKEN = re.compile(
    rf"(?:百分之)?{_NUMBER_BODY}"
    rf"(?:(?:\s*[块元毛角]\s*[{_ZH_DIGITS}0-9]+)+(?:\s*[毛角分])?)?"
)
_ELIDED_NUMBER = re.compile(r".+[百千万亿][一二两三四五六七八九幺1-9]$")
_APPROXIMATE_NUMBER = re.compile(
    r"(?:一两|二三|两三|三四|三五|四五|五六|六七|七八|八九)[十百千万亿]*$"
)
# Kept as a named private rule for compatibility with code that imported the
# old module while the validator now owns the actual markdown gate.
_PUNCTUATION_ONLY = re.compile(r"^[\s，。！？、；：,.!?…—\-（）()【】《》「」『』“”\"'‘’]+$")


def detect_transcript_language(values: Sequence[str]) -> Literal["en", "zh-Hans", "unknown"]:
    """Infer the dominant display language without changing transcript text."""

    sample = " ".join(str(value or "") for value in values)[:120_000]
    if not sample.strip():
        return "unknown"
    han = len(re.findall(r"[\u3400-\u4dbf\u4e00-\u9fff]", sample))
    latin = len(re.findall(r"[A-Za-z]", sample))
    visible = han + latin
    if visible == 0:
        return "unknown"
    if latin / visible >= 0.55 and latin >= han * 1.25:
        return "en"
    if han / visible >= 0.55:
        return "zh-Hans"
    return "unknown"


def normalize_cleanup_candidate(value: str) -> str:
    """Normalize display noise without rewriting spoken content."""

    text = re.sub(r"[ \t\r\n]+", " ", value).strip()
    text = _CJK_SPACE.sub(r"\1", text)
    text = _CJK_PUNCT_SPACE.sub(r"\1\2", text)
    text = _PUNCT_CJK_SPACE.sub(r"\1", text)
    text = _OPEN_CJK_SPACE.sub(r"\1\2", text)
    return _SPACE_BEFORE_PUNCT.sub(r"\1", text).strip()


def contextual_entity_resolutions(
    value: str,
    context_terms: Sequence[str],
    *,
    max_mismatches: int = 1,
) -> list[dict[str, Any]]:
    """Find conservative ASR aliases for exact episode metadata terms."""

    normalized = normalize_cleanup_candidate(value)
    if not normalized:
        return []
    candidates: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for raw_term in context_terms:
        term = normalize_cleanup_candidate(str(raw_term or ""))
        if len(term) < 3 or not re.fullmatch(rf"[{_CJK}]+", term):
            continue
        if term in normalized:
            continue
        # A look-ahead lets a candidate start inside another CJK window.
        pattern = re.compile(rf"(?=([{_CJK}]{{{len(term)}}}))")
        for match in pattern.finditer(normalized):
            source = match.group(1)
            if source == term:
                continue
            mismatches = sum(left != right for left, right in zip(source, term, strict=True))
            if mismatches > max_mismatches:
                continue
            key = (source, term)
            if key in seen:
                continue
            seen.add(key)
            candidates.append(
                {
                    "source": source,
                    "target": term,
                    "confidence": round(1.0 - mismatches / len(term), 3),
                    "evidence": "episode_context",
                }
            )
    candidates.sort(key=lambda item: (-len(item["source"]), -item["confidence"]))
    return candidates


def apply_contextual_entity_resolutions(
    cleanup_output: Mapping[str, Any],
    *,
    context_terms: Sequence[str],
) -> dict[str, Any]:
    """Apply metadata-backed aliases to corrected display text with an audit trail."""

    output = dict(cleanup_output)
    segments = [dict(item) for item in cleanup_output.get("segments", [])]
    applied: list[dict[str, Any]] = []
    for item in segments:
        current = normalize_cleanup_candidate(str(item.get("corrected_text") or ""))
        if not current:
            continue
        resolutions = contextual_entity_resolutions(current, context_terms)
        for resolution in resolutions:
            source = str(resolution["source"])
            target = str(resolution["target"])
            if source not in current or source == target:
                continue
            current = current.replace(source, target)
            changes = [dict(change) for change in item.get("changes", [])]
            changes.append(
                {
                    "source": source,
                    "target": target,
                    "type": "entity",
                    "confidence": float(resolution["confidence"]),
                    "evidence": "episode_context",
                }
            )
            item["corrected_text"] = current
            item["decision"] = "changed"
            item["changes"] = changes
            applied.append(
                {
                    "segment_id": item.get("segment_id"),
                    "source_text": source,
                    "target_text": target,
                    "status": "accepted_context",
                    "reason": "same-length CJK alias matched exact episode metadata",
                    "confidence": float(resolution["confidence"]),
                }
            )
    output["segments"] = segments
    output["context_entity_resolutions"] = applied
    return output


def _compact(value: str) -> str:
    return re.sub(r"\s+", "", normalize_cleanup_candidate(value))


def _parse_zh_number(value: str) -> int | Decimal | None:
    value = re.sub(r"\s+", "", value.removeprefix("百分之"))
    if not value or _APPROXIMATE_NUMBER.fullmatch(value) or _ELIDED_NUMBER.fullmatch(value):
        return None
    if re.fullmatch(r"\d+(?:\.\d+)?", value):
        return Decimal(value) if "." in value else int(value)
    if value.endswith(("万", "亿")) and re.search(r"[点.\d]", value[:-1]):
        base = _parse_zh_number(value[:-1])
        return None if base is None else base * {"万": 10_000, "亿": 100_000_000}[value[-1]]
    if "点" in value or "." in value:
        integer, fraction = re.split(r"[点.]", value, maxsplit=1)
        integer_value = _parse_zh_number(integer) if integer else 0
        if (
            integer_value is None
            or not fraction
            or not all(char in _ZH_DIGITS + "0123456789" for char in fraction)
        ):
            return None
        fraction_value = "".join(str(_ZH_DIGIT_VALUES.get(char, char)) for char in fraction)
        return Decimal(f"{integer_value}.{fraction_value}")
    if all(char in _ZH_DIGITS for char in value):
        return int("".join(str(_ZH_DIGIT_VALUES[char]) for char in value))
    digits = _ZH_DIGIT_VALUES
    units = {"十": 10, "百": 100, "千": 1000, "万": 10_000, "亿": 100_000_000}
    total = 0
    section = 0
    number = 0
    for char in value:
        if char in digits:
            number = digits[char]
        elif char in units:
            unit = units[char]
            if unit >= 10_000:
                section = section + number or 1
                total = total + section * unit if unit == 10_000 else (total + section) * unit
                section = 0
            else:
                section += (number or 1) * unit
            number = 0
        else:
            return None
    return total + section + number


def _spoken_number_form(token: str) -> str | None:
    """Keep omitted units omitted: 一万一 is not the formal integer 一万零一."""

    token = re.sub(r"\s+", "", token)
    if not (re.search(r"[块元毛角]", token) or _ELIDED_NUMBER.fullmatch(token)):
        return None
    parts = re.split(r"([百千万亿块元毛角分])", token)
    rendered: list[str] = []
    for part in parts:
        if not part or part in "百千万亿块元毛角分":
            rendered.append(part)
            continue
        parsed = _parse_zh_number(part)
        if parsed is None:
            return None
        rendered.append(str(parsed))
    return "".join(rendered)


def _numeric_format_is_lossless(source: str, target: str) -> bool:
    """Normalize number values while preserving units, percentages and other words."""

    def projection(value: str) -> str:
        def number(match: re.Match[str]) -> str:
            token = match.group(0)
            spoken = _spoken_number_form(token)
            if spoken is not None:
                return f"<spoken:{spoken}>"
            parsed = _parse_zh_number(token)
            if parsed is None:
                return token
            # Decimal avoids accepting neighbouring large integers after float rounding.
            number_value = format(Decimal(parsed), "f")
            if "." in number_value:
                number_value = number_value.rstrip("0").rstrip(".")
            return f"<{number_value}>{'%' if token.startswith('百分之') else ''}"

        return re.sub(r"\s+", "", _NUMBER_TOKEN.sub(number, normalize_cleanup_candidate(value)))

    return bool(_NUMBER_TOKEN.search(source)) and projection(source) == projection(target)


def _token_merge_is_lossless(source: str, target: str) -> bool:
    normalized_source, _ = apply_deterministic_numeric_formatting(source)
    normalized_target, _ = apply_deterministic_numeric_formatting(target)
    compact_source = re.sub(r"\s+", "", normalize_cleanup_candidate(normalized_source))
    compact_target = re.sub(r"\s+", "", normalize_cleanup_candidate(normalized_target))
    return bool(compact_source) and compact_source.casefold() == compact_target.casefold()


def _homophone_change_is_supported(source: str, target: str) -> bool:
    """Check short spelling repairs acoustically, without accepting paraphrases."""
    if not (
        2 <= len(source) <= 6
        and len(source) == len(target)
        and re.fullmatch(r"[\u3400-\u4dbf\u4e00-\u9fff]+", source + target)
    ):
        return False
    source_syllables, target_syllables = lazy_pinyin(source), lazy_pinyin(target)
    differences = [
        (a, b) for a, b in zip(source_syllables, target_syllables, strict=True) if a != b
    ]
    # A single front/back nasal confusion is common in spoken Mandarin.
    return not differences or (
        len(differences) == 1
        and differences[0][0].removesuffix("g") == differences[0][1].removesuffix("g")
        and any(value.endswith("ng") for value in differences[0])
    )


def _punctuation_change_is_lossless(source: str, target: str) -> bool:
    source_numbers = [re.sub(r"\s+", "", item) for item in _NUMBER_TOKEN.findall(source)]
    target_numbers = [re.sub(r"\s+", "", item) for item in _NUMBER_TOKEN.findall(target)]
    if source_numbers != target_numbers:
        return False
    if re.findall(r"[%‰]|[+−-](?=\s*\d)", source) != re.findall(
        r"[%‰]|[+−-](?=\s*\d)", target
    ):
        return False

    def strip_punctuation(value: str) -> str:
        # Keep whitespace while removing punctuation so token merges remain explicit.
        value = re.sub(
            r"\s*[，。！？、；：,.!?…—\-（）()【】《》「」『』“”\"'‘’]\s*",
            "",
            value,
        )
        # Treat CJK/Latin boundary spaces as display-only, but preserve spaces in
        # an English token such as ``Open AI`` for the token_merge validator.
        value = re.sub(
            rf"(?<=[{_CJK}])\s+(?=[A-Za-z0-9])|(?<=[A-Za-z0-9])\s+(?=[{_CJK}])",
            "",
            value,
        )
        return re.sub(r"[^\w\s\u3400-\u4dbf\u4e00-\u9fff]", "", value, flags=re.UNICODE)

    return strip_punctuation(source) == strip_punctuation(target)


def _apply_declared_changes(candidate: str, changes: Sequence[Mapping[str, Any]]) -> str | None:
    working = normalize_cleanup_candidate(candidate)
    for change in changes:
        source = normalize_cleanup_candidate(str(change.get("source") or ""))
        target = normalize_cleanup_candidate(str(change.get("target") or ""))
        if not source or not target or source == target:
            return None
        if source not in working:
            if change.get("type") == "punctuation" and _punctuation_change_is_lossless(
                working, source
            ):
                # Providers differ in CJK/Latin boundary spacing. A whole-segment
                # punctuation patch can still replay if every spoken token matches.
                working = target
                continue
            # A nested numeric declaration may be redundant after a larger replacement.
            if _compact(target) in _compact(working):
                continue
            return None
        replacement_count = (
            -1 if change.get("type") in {"entity", "homophone", "token_merge"} else 1
        )
        working = working.replace(source, target, replacement_count)
    return working


def apply_deterministic_numeric_formatting(value: str) -> tuple[str, list[dict[str, Any]]]:
    """Format numeric expressions, retaining colloquial units and ordinary speech."""

    source = normalize_cleanup_candidate(value)
    changes: list[dict[str, Any]] = []

    def replace(match: re.Match[str]) -> str:
        token = match.group(0)
        compact = re.sub(r"\s+", "", token)
        following = source[match.end() :].lstrip()
        preceding = source[: match.start()].rstrip()
        if compact in {"万一", "万千", "千千万万"} or _APPROXIMATE_NUMBER.fullmatch(compact):
            return token
        if compact == "千万" and not re.match(r"[元美元人家头吨辆]", following):
            return token
        if preceding.endswith(("第", "星期", "礼拜")):
            return token
        # Mixed Arabic/unit notation is already readable; don't turn its 千 into 1000.
        if not re.search(rf"[{_ZH_DIGITS}点]|百分之", compact) and re.search(r"\d", compact):
            return token
        if len(compact) == 1:
            calendar = bool(re.match(r"月|日|号", following))
            money = bool(
                re.match(
                    r"[元块毛角](?:钱|人民币|左右|多|以上|以下|上下|起|整|和|到|[，。；、！？,.!?]|$)",
                    following,
                )
            )
            quantity = bool(re.match(r"倍|度|公里|公斤|毫升|秒", following))
            if not (calendar or money or quantity) or (compact in {"一", "两"} and not calendar):
                return token
        target = _spoken_number_form(compact)
        if target is None:
            parsed = _parse_zh_number(compact)
            if parsed is None:
                return token
            target = str(parsed)
            if compact.endswith(("万", "亿")):
                unit = compact[-1]
                scaled = Decimal(parsed) / {"万": 10_000, "亿": 100_000_000}[unit]
                target = f"{scaled:f} {unit}"
            if compact.startswith("百分之"):
                target += "%"
        target = re.sub(rf"(?<=[{_CJK}])(?=\d)|(?<=\d)(?=[{_CJK}])", " ", target)
        if target == token:
            return token
        if not _numeric_format_is_lossless(token, target):
            return token
        changes.append(
            {
                "source": token,
                "target": target,
                "type": "numeric_format",
                "confidence": 1.0,
                "evidence": "deterministic_rule",
            }
        )
        return target

    formatted = _NUMBER_TOKEN.sub(replace, source)
    formatted = re.sub(rf"(?<=[{_CJK}])(?=\d)", " ", formatted)
    formatted = re.sub(rf"(?<=\d)(?=[{_CJK}])", " ", formatted)
    # A repeated numeral may occur first in ordinary speech (星期三，三月).
    # Without offsets, use one exact segment patch when token patches would
    # replay at the wrong occurrence. This changes only the audit granularity.
    replayed = _apply_declared_changes(source, changes)
    if changes and (replayed is None or _compact(replayed) != _compact(formatted)):
        changes = [
            {
                "source": source,
                "target": formatted,
                "type": "numeric_format",
                "confidence": 1.0,
                "evidence": "deterministic_rule",
            }
        ]
    return formatted, changes


__all__ = [
    "apply_contextual_entity_resolutions",
    "apply_deterministic_numeric_formatting",
    "contextual_entity_resolutions",
    "detect_transcript_language",
    "normalize_cleanup_candidate",
]
