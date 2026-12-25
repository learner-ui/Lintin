from __future__ import annotations

import re

from podcast_news_lab.schemas import TranscriptSegment

REPEATED_PHRASE = re.compile(r"(.{2,20}?)(?:\1){3,}")


def clean_text(value: str) -> str:
    text = re.sub(r"[ \t]+", " ", value).strip()
    text = REPEATED_PHRASE.sub(lambda match: match.group(1), text)
    return text


def clean_segments(segments: list[TranscriptSegment]) -> list[TranscriptSegment]:
    cleaned: list[TranscriptSegment] = []
    previous = ""
    for segment in segments:
        text = clean_text(segment.text)
        if not text:
            continue
        if text == previous and len(text) <= 30:
            continue
        previous = text
        cleaned.append(segment.model_copy(update={"text": text}))
    return cleaned
