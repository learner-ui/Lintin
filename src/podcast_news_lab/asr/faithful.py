from __future__ import annotations

from collections.abc import Mapping, Sequence

from podcast_news_lab.schemas import TranscriptSegment

TERMINAL = "。！？!?；;，,.…—-"
QUESTION_ENDINGS = ("吗", "呢", "吧", "没有", "如何", "为什么", "哪些", "什么")


def apply_exact_corrections(text: str, corrections: Mapping[str, str]) -> str:
    corrected = text
    for source, target in corrections.items():
        corrected = corrected.replace(source, target)
    return corrected


def _finish_paragraph(text: str) -> str:
    stripped = text.rstrip()
    terminal_probe = stripped.rstrip("\"'”’）)]")
    if not terminal_probe or terminal_probe[-1] in TERMINAL:
        return stripped
    if stripped.endswith(QUESTION_ENDINGS):
        return stripped + "？"
    latin_chars = sum(character.isascii() and character.isalpha() for character in stripped)
    return stripped + ("." if latin_chars > len(stripped) / 2 else "。")


def _segment_separator(previous: str, current: str) -> str:
    if not previous or not current:
        return ""
    if previous[-1] in "（([{'\"“‘" or current[0] in "。！？；：，、,.!?;:%）)]}'\"”’":
        return ""
    if previous[-1].isascii() and current[0].isascii():
        return " "
    return ""


def render_faithful_markdown(
    title: str,
    segments: Sequence[TranscriptSegment],
    *,
    corrections: Mapping[str, str] | None = None,
    human_reviewed: bool = False,
    revision_label: str | None = None,
    max_paragraph_chars: int = 260,
    pause_break_seconds: float = 1.35,
) -> str:
    replacements = corrections or {}
    paragraphs: list[str] = []
    current: list[str] = []
    current_chars = 0
    previous_end: float | None = None

    for segment in segments:
        text = apply_exact_corrections(segment.text.strip(), replacements)
        if not text:
            continue
        pause = segment.start_seconds - previous_end if previous_end is not None else 0.0
        should_break = (
            pause >= pause_break_seconds or current_chars + len(text) > max_paragraph_chars
        )
        if current and should_break:
            paragraphs.append(_finish_paragraph("".join(current)))
            current = []
            current_chars = 0
        separator = _segment_separator(current[-1], text) if current else ""
        current.append(separator + text)
        current_chars += len(separator) + len(text)
        previous_end = segment.end_seconds

    if current:
        paragraphs.append(_finish_paragraph("".join(current)))

    status = revision_label or (
        "人工听校标准稿" if human_reviewed else "本地忠实纠错稿（待人工终校）"
    )
    note = "只增加标点、分段并应用有证据的明确错词替换；不改写、不概括、不删减原音中的口语词。"
    body = "\n\n".join(paragraphs)
    return f"# {title}\n\n> 版本：{status}\n>\n> {note}\n\n## 逐字稿\n\n{body}\n"
