"""Pure readability measurements and gates for corrected transcripts.

This module deliberately has no filesystem writes, database access, provider calls,
or CLI concerns.  The formatter keeps importing these functions through its
legacy module so existing audit and repair scripts remain source-compatible.
"""

from __future__ import annotations

import difflib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    from transcript_readability_rules import (
        CONTINUATION_ENDINGS,
        CONTINUATION_STARTS,
        HEADLINE_ACTION,
        HEADLINE_BAD_START,
        LONG_SENTENCE_BREAK_MARKERS,
        NEW_SENTENCE_STARTS,
        SOURCE_OR_DATE_START,
        STRONG_CONTINUATION_STARTS,
        STRUCTURAL_HEADING,
    )
except ModuleNotFoundError:
    from scripts.transcript_readability_rules import (
        CONTINUATION_ENDINGS,
        CONTINUATION_STARTS,
        HEADLINE_ACTION,
        HEADLINE_BAD_START,
        LONG_SENTENCE_BREAK_MARKERS,
        NEW_SENTENCE_STARTS,
        SOURCE_OR_DATE_START,
        STRONG_CONTINUATION_STARTS,
        STRUCTURAL_HEADING,
    )


BODY_MARKER = "## 逐字稿"
PROSE_PUNCTUATION = frozenset("，。！？；：、,!?;:")
TERMINAL_PUNCTUATION = frozenset("。！？")
MARKDOWN_HEADING = re.compile(r"^###\s+(.+?)\s*$")
ASCII_WORD = re.compile(r"[A-Za-z0-9%]")


def is_decimal_or_domain_dot(text: str, index: int) -> bool:
    if text[index] != "." or index == 0 or index + 1 >= len(text):
        return False
    return bool(ASCII_WORD.match(text[index - 1]) and ASCII_WORD.match(text[index + 1]))


def is_ignorable_content_char(text: str, index: int) -> bool:
    char = text[index]
    if char.isspace() or char == "#":
        return True
    if char == ".":
        return not is_decimal_or_domain_dot(text, index)
    return char in PROSE_PUNCTUATION


def content_key(text: str) -> str:
    return "".join(
        char for index, char in enumerate(text) if not is_ignorable_content_char(text, index)
    )


def content_positions(text: str) -> list[int]:
    return [index for index in range(len(text)) if not is_ignorable_content_char(text, index)]


def boundary_map(source: str, target: str, boundaries: list[int]) -> list[int]:
    matcher = difflib.SequenceMatcher(a=source, b=target, autojunk=False)
    blocks = matcher.get_matching_blocks()
    mapped: list[int] = []
    for boundary in boundaries:
        if boundary <= 0:
            mapped.append(0)
            continue
        if boundary >= len(source):
            mapped.append(len(target))
            continue
        containing = next(
            (
                block
                for block in blocks
                if block.a <= boundary <= block.a + block.size and block.size
            ),
            None,
        )
        if containing:
            mapped.append(containing.b + (boundary - containing.a))
            continue
        left = max(
            (block for block in blocks if block.a + block.size <= boundary),
            key=lambda block: block.a + block.size,
            default=None,
        )
        right = min(
            (block for block in blocks if block.a >= boundary),
            key=lambda block: block.a,
            default=None,
        )
        if left and right and right.a > left.a + left.size:
            source_gap = right.a - (left.a + left.size)
            target_gap = right.b - (left.b + left.size)
            ratio = (boundary - (left.a + left.size)) / source_gap
            mapped.append(round(left.b + left.size + ratio * target_gap))
        elif left:
            mapped.append(min(len(target), left.b + left.size))
        elif right:
            mapped.append(max(0, right.b))
        else:
            mapped.append(round(boundary * len(target) / max(1, len(source))))
    result: list[int] = []
    previous = 0
    for value in mapped:
        value = max(previous, min(len(target), value))
        result.append(value)
        previous = value
    return result


@dataclass(frozen=True)
class Segment:
    start_seconds: float
    end_seconds: float
    raw_text: str
    text: str
    heading: bool = False


@dataclass(frozen=True)
class ParsedTranscript:
    prefix: str
    body: str
    explicit_headings: frozenset[str]


def parse_transcript(text: str) -> ParsedTranscript:
    if BODY_MARKER not in text:
        raise ValueError(f"missing {BODY_MARKER!r}")
    prefix, body = text.split(BODY_MARKER, 1)
    explicit_headings = frozenset(
        content_key(match.group(1))
        for line in body.splitlines()
        if (match := MARKDOWN_HEADING.match(line))
    )
    body_lines = []
    for line in body.splitlines():
        match = MARKDOWN_HEADING.match(line)
        body_lines.append(match.group(1) if match else line)
    return ParsedTranscript(
        prefix=prefix.rstrip(),
        body="\n".join(body_lines).strip(),
        explicit_headings=explicit_headings,
    )


def normalize_existing_punctuation(text: str) -> str:
    text = text.strip()
    text = re.sub(r"\?+", "？", text)
    text = re.sub(r"!+", "！", text)
    text = re.sub(r"(?<!\d),(?!\d)", "，", text)
    text = re.sub(r"(?<![A-Za-z0-9])\.(?![A-Za-z0-9])", "。", text)
    text = re.sub(r"[？！][，。；：]+", lambda match: match.group(0)[0], text)
    text = re.sub(r"。+[，；：]+", "。", text)
    text = re.sub(r"，{2,}", "，", text)
    text = re.sub(r"。{2,}", "。", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip("， ")


def strip_prose_punctuation(text: str) -> str:
    output = []
    for index, char in enumerate(text):
        if (char == "." and is_decimal_or_domain_dot(text, index)) or (
            char not in PROSE_PUNCTUATION and char != "."
        ):
            output.append(char)
    return re.sub(r"\s+", " ", "".join(output)).strip()


def normalize_typographic_spacing(text: str) -> str:
    text = re.sub(r"\s+", " ", text.strip())
    text = re.sub(r"(?<=[\u3400-\u9fff]) (?=[\u3400-\u9fff])", "", text)
    text = re.sub(r"(?<=[，。！？；：、])\s+", "", text)
    text = re.sub(r"\s+(?=[，。！？；：、])", "", text)
    text = re.sub(r"(?<=[\u3400-\u9fff])(?=[A-Za-z0-9])", " ", text)
    text = re.sub(r"(?<=[A-Za-z0-9%])(?=[\u3400-\u9fff])", " ", text)
    text = re.sub(r"(?<=[A-Za-z])(?=\d)", " ", text)
    text = re.sub(r"(?<=\d)\s*\.\s*(?=\d)", ".", text)
    text = re.sub(r"(?<=[A-Za-z])\s*\.\s*(?=[A-Za-z])", ".", text)
    return text.strip()


def shorten_long_sentences(text: str, max_chars: int = 96) -> str:
    output = text
    while True:
        changed = False
        sentence_start = 0
        for terminal_match in re.finditer(r"[。！？]", output):
            sentence_end = terminal_match.start()
            sentence = output[sentence_start:sentence_end]
            if len(content_key(sentence)) <= max_chars:
                sentence_start = terminal_match.end()
                continue
            midpoint = len(sentence) / 2
            marker_positions = [
                match.start()
                for marker in LONG_SENTENCE_BREAK_MARKERS
                for match in re.finditer(re.escape(marker), sentence)
                if len(content_key(sentence[: match.start()])) >= 38
                and len(content_key(sentence[match.start() :])) >= 30
            ]
            if marker_positions:
                split_at = min(marker_positions, key=lambda position: abs(position - midpoint))
                replacement = "？" if looks_like_question(sentence[:split_at]) else "。"
            else:
                comma_positions = [
                    position
                    for position, char in enumerate(sentence)
                    if char == "，"
                    and len(content_key(sentence[:position])) >= 38
                    and len(content_key(sentence[position + 1 :])) >= 30
                    and not sentence[position + 1 :].startswith(STRONG_CONTINUATION_STARTS)
                ]
                if not comma_positions:
                    sentence_start = terminal_match.end()
                    continue
                split_at = min(comma_positions, key=lambda position: abs(position - midpoint))
                replacement = "？" if looks_like_question(sentence[:split_at]) else "。"
            absolute = sentence_start + split_at
            if output[absolute] == "，":
                output = output[:absolute] + replacement + output[absolute + 1 :]
            elif absolute > 0 and output[absolute - 1] == "，":
                output = output[: absolute - 1] + replacement + output[absolute:]
            else:
                output = output[:absolute] + replacement + output[absolute:]
            changed = True
            break
        if not changed:
            return output


def repair_dangling_punctuation(text: str) -> str:
    repaired = re.sub(r"(?<=[A-Za-z])[，。](?=[A-Za-z])", "", text)
    repaired = re.sub(r"游戏。(?=[A-Z])", "游戏 ", repaired)
    repaired = re.sub(
        r"Claude (?=美国(?:中央司令部|国防部))",
        "Claude。",
        repaired,
    )
    repaired = re.sub(r"有哪些，(?=\S)", "有哪些", repaired)
    repaired = repaired.replace("专注于。", "专注于")
    repaired = re.sub(
        r"。(?=(?:已经|正在|仍然|仍旧|都是|都|由|去|走进|售卖|获得|用于|"
        r"负责|并没有|达到|低于|高于|要比|分别|表明|显示|指出|认为|表示|"
        r"透露|强调|确认|希望|要求|推动|支付|提供|让|使|跌破|突破|超过|"
        r"提升|降低|投入|排名|开出|打印出|放任|很好看|往往|第一个|只有|"
        r"无法|继续|反而|甚至|加入|推出|发布|改进|吸引|带来|导致|造成|"
        r"一直|也|并且|以及|和|而))",
        "，",
        repaired,
    )
    repaired = re.sub(r"(如果[^。！？]{0,60})。(?=\S)", r"\1，", repaired)
    repaired = re.sub(
        r"？(?=(?:就会|会|能够|可以|需要|吸引|导致|成为|进入|带来|"
        r"发生|出现|获得|产生|达到))",
        "，",
        repaired,
    )
    repaired = re.sub(r"[，；：]+([。！？])", r"\1", repaired)
    repaired = re.sub(r"([。！？])[，；：。]+", r"\1", repaired)
    return repaired


def split_long_paragraph(text: str, max_chars: int = 165) -> list[str]:
    sentences = [
        match.group(0).strip()
        for match in re.finditer(r".+?[。！？](?:[”’」』])?", text)
        if match.group(0).strip()
    ]
    if not sentences or len(content_key(text)) <= max_chars:
        return [text]
    paragraphs: list[str] = []
    current_sentences: list[str] = []
    for sentence in sentences:
        current = "".join(current_sentences)
        if current and len(content_key(current + sentence)) > max_chars:
            if (
                content_key(sentence).startswith(STRONG_CONTINUATION_STARTS)
                and len(current_sentences) > 1
            ):
                carry = current_sentences.pop()
                paragraphs.append("".join(current_sentences))
                current_sentences = [carry]
            else:
                paragraphs.append(current)
                current_sentences = []
        current_sentences.append(sentence)
    if current_sentences:
        paragraphs.append("".join(current_sentences))
    return paragraphs


def looks_like_question(text: str) -> bool:
    compact = content_key(text)
    interrogatives = (
        "为什么",
        "为何",
        "如何",
        "哪些",
        "什么",
        "多少",
        "多大",
        "怎么样",
        "怎样",
        "会不会",
        "能不能",
        "要不要",
    )
    if compact.endswith(("哪些", "为什么", "为何", "如何")):
        return False
    if compact.endswith(("之后", "以后", "情况下")):
        return False
    return any(word in compact for word in interrogatives) or any(
        compact.endswith(word) for word in ("吗", "呢", "没有", "是否")
    )


def clause_boundary(clause: str, next_clause: str, sentence_chars: int) -> str:
    compact = content_key(clause)
    if looks_like_question(compact):
        return "？"
    if compact.endswith(CONTINUATION_ENDINGS):
        return "，"
    if next_clause.startswith(CONTINUATION_STARTS + STRONG_CONTINUATION_STARTS):
        return "，"
    if sentence_chars >= 24 and next_clause.startswith(NEW_SENTENCE_STARTS):
        return "。"
    if sentence_chars >= 36 and compact.endswith(("了", "着", "过", "完成")):
        return "。"
    return "，"


def punctuate_internal_spaces(text: str) -> str:
    if not text:
        return text
    parts = [part for part in re.split(r"\s+", text) if part]
    if len(parts) == 1:
        return parts[0]
    output: list[str] = []
    sentence_chars = 0
    for index, part in enumerate(parts):
        output.append(part)
        sentence_chars += len(content_key(part))
        if index + 1 == len(parts):
            continue
        next_part = parts[index + 1]
        left_ascii = bool(part and ASCII_WORD.match(part[-1]))
        right_ascii = bool(next_part and ASCII_WORD.match(next_part[0]))
        if left_ascii or right_ascii:
            output.append(" ")
            continue
        punctuation = clause_boundary(part, next_part, sentence_chars)
        output.append(punctuation)
        if punctuation in TERMINAL_PUNCTUATION:
            sentence_chars = 0
    return "".join(output)


def segment_terminal(
    text: str,
    next_text: str,
    pause_seconds: float,
    sentence_chars: int,
) -> str:
    stripped = text.rstrip()
    if stripped and stripped[-1] in TERMINAL_PUNCTUATION:
        return ""
    if looks_like_question(stripped):
        return "？"
    compact = content_key(stripped)
    next_compact = content_key(next_text)
    if "这里是声动早咖啡" in compact and "我是来自声动活泼" in compact:
        return "。"
    if (
        compact.endswith(("超过", "大约", "接近", "达到", "约为", "不到", "低于", "高于"))
        and next_compact[:1].isdigit()
    ):
        return ""
    if compact[-1:].isdigit() and next_compact.startswith(
        ("万", "亿", "千", "百", "年", "月", "号", "元", "美元", "人民币", "%")
    ):
        return ""
    if compact.endswith(CONTINUATION_ENDINGS):
        return "，"
    if compact.endswith(("认为", "表示", "指出", "显示", "提到", "透露", "强调", "确认", "宣布")):
        return "，"
    if next_text.startswith(CONTINUATION_STARTS + STRONG_CONTINUATION_STARTS):
        return "，"
    if pause_seconds >= 1.0:
        return "。"
    if sentence_chars >= 52:
        return "。"
    if sentence_chars >= 28 and next_text.startswith(NEW_SENTENCE_STARTS):
        return "。"
    if sentence_chars >= 30 and compact.endswith(("了", "着", "过", "完成")):
        return "。"
    return "，"


def is_heading_candidate(
    text: str,
    next_text: str,
    *,
    explicit_headings: frozenset[str],
    segment_index: int,
    pause_before_seconds: float,
    pause_after_seconds: float,
    in_news_brief: bool,
) -> bool:
    compact = content_key(text)
    if compact in explicit_headings:
        return True
    if segment_index < 3 or len(compact) < 4 or len(compact) > 32:
        return False
    if STRUCTURAL_HEADING.match(compact):
        return True
    if not in_news_brief:
        return False
    if pause_before_seconds < 0.45 and pause_after_seconds < 0.4:
        return False
    if pause_before_seconds < 0.8 and not HEADLINE_ACTION.search(compact):
        return False
    if not SOURCE_OR_DATE_START.match(content_key(next_text)):
        return False
    if looks_like_question(compact):
        return False
    if compact.startswith(
        (
            "以上就是",
            "下面",
            "欢迎来到",
            "好了",
            "嗨",
            "声动",
            "用声音",
            "另外",
            *HEADLINE_BAD_START,
        )
    ):
        return False
    return not re.search(r"[，。！？；：]", text)


def structural_title_incomplete(text: str) -> bool:
    compact = content_key(text)
    return bool(
        compact == "中国年轻人"
        or compact.endswith(("具备", "的", "规模大", "收购方案", "对流量趋势"))
        or re.search(r"对进入.+市场$", compact)
        or re.search(r"让.+界限$", compact)
    )


def slice_segments(
    parsed: ParsedTranscript,
    raw_segments: list[dict[str, Any]],
) -> tuple[list[Segment], float]:
    raw_keys = [content_key(str(item.get("text") or "")) for item in raw_segments]
    source = "".join(raw_keys)
    target = content_key(parsed.body)
    similarity = difflib.SequenceMatcher(a=source, b=target, autojunk=False).ratio()
    if similarity < 0.75:
        raise ValueError(f"raw/corrected alignment ratio too low: {similarity:.4f}")

    raw_boundaries = [0]
    for key in raw_keys:
        raw_boundaries.append(raw_boundaries[-1] + len(key))
    target_boundaries = boundary_map(source, target, raw_boundaries)
    positions = content_positions(parsed.body)

    segments: list[Segment] = []
    for index, raw in enumerate(raw_segments):
        key_start = target_boundaries[index]
        key_end = target_boundaries[index + 1]
        if key_start >= key_end or not positions:
            continue
        original_start = positions[min(key_start, len(positions) - 1)]
        original_end = positions[min(key_end - 1, len(positions) - 1)] + 1
        sliced = parsed.body[original_start:original_end]
        sliced = re.sub(r"^###\s+", "", sliced.strip())
        sliced = normalize_existing_punctuation(sliced)
        if not content_key(sliced):
            continue
        segments.append(
            Segment(
                start_seconds=float(raw.get("start_seconds", 0.0)),
                end_seconds=float(raw.get("end_seconds", 0.0)),
                raw_text=str(raw.get("text") or ""),
                text=sliced,
            )
        )
    if segments:
        first_position = positions[0]
        first_segment_position = positions[target_boundaries[0]]
        if first_position < first_segment_position:
            raise ValueError("unmapped corrected content before first segment")
        if target_boundaries[-1] < len(target):
            tail_start = positions[target_boundaries[-1]]
            tail = normalize_existing_punctuation(parsed.body[tail_start:])
            last = segments[-1]
            segments[-1] = Segment(
                start_seconds=last.start_seconds,
                end_seconds=last.end_seconds,
                raw_text=last.raw_text,
                text=last.text + tail,
            )
    return segments, similarity


def render_body(
    segments: list[Segment],
    explicit_headings: frozenset[str],
) -> tuple[str, list[str]]:
    brief_start_seconds = next(
        (
            segment.start_seconds
            for index, segment in enumerate(segments)
            if index
            and segment.start_seconds - segments[index - 1].end_seconds >= 3.0
            and segment.start_seconds >= 20.0
        ),
        0.0,
    )
    brief_end_seconds = next(
        (
            segment.start_seconds
            for segment in segments
            if "欢迎来到今天的轻解读" in content_key(segment.text)
            or "下面和我一同走进到今天的轻解读" in content_key(segment.text)
            or "下面和我一同走进今天的轻解读" in content_key(segment.text)
        ),
        float("inf"),
    )
    prepared: list[Segment] = []
    index = 0
    while index < len(segments):
        segment = segments[index]
        compact = content_key(segment.text)
        structural = STRUCTURAL_HEADING.match(compact)
        if structural:
            prefix = structural.group(0)
            remainder = segment.text[len(prefix) :].lstrip(" ：:")
            if not remainder and index + 1 < len(segments):
                heading_parts: list[str] = []
                consumed = 1
                while index + consumed < len(segments) and consumed <= 3:
                    following = segments[index + consumed]
                    if heading_parts and not structural_title_incomplete("".join(heading_parts)):
                        break
                    if SOURCE_OR_DATE_START.match(content_key(following.text)):
                        break
                    candidate = "".join(heading_parts) + following.text
                    if len(content_key(candidate)) > 46:
                        break
                    heading_parts.append(following.text.rstrip("，。！？；： "))
                    consumed += 1
                heading_text = f"{prefix}：{''.join(heading_parts)}"
                prepared.append(
                    Segment(
                        start_seconds=segment.start_seconds,
                        end_seconds=segments[index + consumed - 1].end_seconds,
                        raw_text="".join(
                            item.raw_text for item in segments[index : index + consumed]
                        ),
                        text=heading_text,
                        heading=True,
                    )
                )
                index += consumed
                continue
            comma_match = re.match(r"^(.{2,24}?)[，。！？]\s*(.+)$", remainder)
            if comma_match:
                prepared.append(
                    Segment(
                        start_seconds=segment.start_seconds,
                        end_seconds=segment.end_seconds,
                        raw_text=segment.raw_text,
                        text=f"{prefix}：{comma_match.group(1)}",
                        heading=True,
                    )
                )
                prepared.append(
                    Segment(
                        start_seconds=segment.start_seconds,
                        end_seconds=segment.end_seconds,
                        raw_text=segment.raw_text,
                        text=comma_match.group(2),
                    )
                )
                index += 1
                continue
            terminal_match = re.match(r"^(.+?)[。！？]\s*(.+)$", remainder)
            if terminal_match:
                prepared.append(
                    Segment(
                        start_seconds=segment.start_seconds,
                        end_seconds=segment.end_seconds,
                        raw_text=segment.raw_text,
                        text=f"{prefix}：{terminal_match.group(1)}",
                        heading=True,
                    )
                )
                prepared.append(
                    Segment(
                        start_seconds=segment.start_seconds,
                        end_seconds=segment.end_seconds,
                        raw_text=segment.raw_text,
                        text=terminal_match.group(2),
                    )
                )
                index += 1
                continue
        if index + 2 < len(segments):
            following = segments[index + 1]
            after_following = segments[index + 2]
            pause_before = (
                max(0.0, segment.start_seconds - segments[index - 1].end_seconds) if index else 0.0
            )
            between = max(0.0, following.start_seconds - segment.end_seconds)
            pause_after = max(0.0, after_following.start_seconds - following.end_seconds)
            combined = f"{segment.text} {following.text}"
            combined_key = content_key(combined)
            if (
                (pause_before >= 0.8 or pause_after >= 0.4)
                and between < 0.45
                and 4 <= len(combined_key) <= 42
                and SOURCE_OR_DATE_START.match(content_key(after_following.text))
                and not looks_like_question(combined_key)
                and HEADLINE_ACTION.search(combined_key)
                and brief_start_seconds <= segment.start_seconds < brief_end_seconds
                and not combined_key.startswith(HEADLINE_BAD_START)
            ):
                prepared.append(
                    Segment(
                        start_seconds=segment.start_seconds,
                        end_seconds=following.end_seconds,
                        raw_text=segment.raw_text + following.raw_text,
                        text=combined,
                        heading=True,
                    )
                )
                index += 2
                continue
        prepared.append(segment)
        index += 1

    classified: list[Segment] = []
    for index, segment in enumerate(prepared):
        next_text = prepared[index + 1].text if index + 1 < len(prepared) else ""
        pause_before = (
            max(0.0, segment.start_seconds - prepared[index - 1].end_seconds) if index else 0.0
        )
        pause_after = (
            max(0.0, prepared[index + 1].start_seconds - segment.end_seconds)
            if index + 1 < len(prepared)
            else 9.0
        )
        classified.append(
            Segment(
                start_seconds=segment.start_seconds,
                end_seconds=segment.end_seconds,
                raw_text=segment.raw_text,
                text=segment.text,
                heading=segment.heading
                or is_heading_candidate(
                    segment.text,
                    next_text,
                    explicit_headings=explicit_headings,
                    segment_index=index,
                    pause_before_seconds=pause_before,
                    pause_after_seconds=pause_after,
                    in_news_brief=(
                        brief_start_seconds <= segment.start_seconds < brief_end_seconds
                    ),
                ),
            )
        )

    blocks: list[str] = []
    paragraph: list[str] = []
    paragraph_chars = 0
    sentence_count = 0
    current_sentence_chars = 0
    headings: list[str] = []

    def flush() -> None:
        nonlocal paragraph, paragraph_chars, sentence_count, current_sentence_chars
        if paragraph:
            rendered = normalize_typographic_spacing("".join(paragraph)).rstrip("，；： ")
            rendered = rendered.replace(
                "用声音，碰撞世界，声动活泼",
                "用声音，碰撞世界。声动活泼",
            ).replace(
                "声动早咖啡，与你轻松同步，日常生活与商业世界",
                "声动早咖啡，与你轻松同步日常生活与商业世界",
            )
            if rendered and rendered[-1] not in TERMINAL_PUNCTUATION:
                rendered += "。"
            rendered = repair_dangling_punctuation(rendered)
            rendered = shorten_long_sentences(rendered)
            blocks.extend(split_long_paragraph(rendered))
        paragraph = []
        paragraph_chars = 0
        sentence_count = 0
        current_sentence_chars = 0

    for index, segment in enumerate(classified):
        next_segment = classified[index + 1] if index + 1 < len(classified) else None
        if segment.heading:
            flush()
            heading_text = normalize_typographic_spacing(
                normalize_existing_punctuation(segment.text).rstrip("，。！？；： ")
            )
            headings.append(heading_text)
            blocks.append(f"### {heading_text}")
            continue

        text = punctuate_internal_spaces(strip_prose_punctuation(segment.text))
        terminal_parts = re.split(r"[。！？]", text)
        if len(terminal_parts) > 1:
            current_sentence_chars = len(content_key(terminal_parts[-1]))
        else:
            current_sentence_chars += len(content_key(text))
        next_text = next_segment.text if next_segment and not next_segment.heading else ""
        pause = (
            9.0
            if next_segment is None or next_segment.heading
            else max(0.0, next_segment.start_seconds - segment.end_seconds)
        )
        terminal = segment_terminal(text, next_text, pause, current_sentence_chars)
        text = normalize_typographic_spacing(text + terminal)
        paragraph.append(text)
        paragraph_chars += len(content_key(text))
        sentence_count += sum(text.count(char) for char in TERMINAL_PUNCTUATION)
        if terminal in TERMINAL_PUNCTUATION:
            current_sentence_chars = 0

        next_is_heading = bool(next_segment and next_segment.heading)
        next_is_continuation = bool(
            next_segment
            and (
                content_key(next_segment.text).startswith(STRONG_CONTINUATION_STARTS)
                or (
                    re.search(r"[A-Za-z]$", content_key(segment.text))
                    and re.match(r"[A-Za-z]", content_key(next_segment.text))
                )
                or content_key(segment.text).endswith(
                    (
                        "表示",
                        "认为",
                        "指出",
                        "显示",
                        "提到",
                        "透露",
                        "强调",
                        "确认",
                        "宣布",
                    )
                )
            )
        )
        should_flush = (
            next_is_heading
            or paragraph_chars >= 180
            or (
                not next_is_continuation
                and (pause >= 1.25 or paragraph_chars >= 150 or sentence_count >= 3)
            )
        )
        if should_flush:
            flush()
    flush()
    merged_blocks: list[str] = []
    for block in blocks:
        is_heading = block.startswith("### ")
        starts_with_continuation = content_key(block).startswith(STRONG_CONTINUATION_STARTS)
        if (
            not is_heading
            and starts_with_continuation
            and merged_blocks
            and not merged_blocks[-1].startswith("### ")
        ):
            combined = merged_blocks.pop().rstrip("。！？") + "，" + block
            combined = repair_dangling_punctuation(combined)
            combined = shorten_long_sentences(combined)
            merged_blocks.extend(split_long_paragraph(combined))
        else:
            merged_blocks.append(block)
    return "\n\n".join(merged_blocks), headings


def metrics(markdown: str) -> dict[str, Any]:
    """Return deterministic readability measurements for one transcript."""
    if BODY_MARKER not in markdown:
        raise ValueError(f"missing {BODY_MARKER!r}")
    _prefix, body = markdown.split(BODY_MARKER, 1)
    paragraphs = [
        line.strip() for line in body.splitlines() if line.strip() and not line.startswith("### ")
    ]
    heading_list = [
        match.group(1) for line in markdown.splitlines() if (match := MARKDOWN_HEADING.match(line))
    ]
    sentences = [
        content_key(item)
        for paragraph in paragraphs
        for item in re.split(r"[。！？]", paragraph)
        if content_key(item)
    ]
    return {
        "heading_count": len(heading_list),
        "headings": heading_list,
        "paragraph_count": len(paragraphs),
        "max_paragraph_chars": max(
            (len(content_key(item)) for item in paragraphs),
            default=0,
        ),
        "max_sentence_chars": max((len(item) for item in sentences), default=0),
        "ascii_question_marks": markdown.count("?"),
        "invalid_terminal_sequences": len(re.findall(r"[，。！？；：、]{2,}", markdown)),
        "cjk_whitespace_cjk": len(re.findall(r"[\u3400-\u9fff][ \t]+[\u3400-\u9fff]", markdown)),
        "body_paragraphs_without_terminal": sum(
            not paragraph.endswith(tuple(TERMINAL_PUNCTUATION)) for paragraph in paragraphs
        ),
    }


def gate(metrics_payload: dict[str, Any]) -> tuple[str, list[str]]:
    """Apply the approved readability limits without changing transcript text."""
    failures: list[str] = []
    for field in (
        "ascii_question_marks",
        "invalid_terminal_sequences",
        "cjk_whitespace_cjk",
        "body_paragraphs_without_terminal",
    ):
        if metrics_payload[field]:
            failures.append(f"{field}={metrics_payload[field]}")
    if metrics_payload["max_paragraph_chars"] > 190:
        failures.append(f"max_paragraph_chars={metrics_payload['max_paragraph_chars']} > 190")
    if metrics_payload["max_sentence_chars"] > 120:
        failures.append(f"max_sentence_chars={metrics_payload['max_sentence_chars']} > 120")
    if metrics_payload["heading_count"] == 0:
        failures.append("heading_count=0")
    return ("PASS" if not failures else "FAIL"), failures


def load_raw_segments(raw_path: Path) -> list[dict[str, Any]]:
    """Read raw segment payloads without mutating the source artifact."""
    payload = json.loads(raw_path.read_text(encoding="utf-8"))
    return list(payload.get("segments") or [])
