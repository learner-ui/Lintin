from __future__ import annotations

import re
from collections.abc import Sequence

from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRTranscriptionRequest,
    CanonicalSegment,
    CanonicalTranscript,
    CanonicalWord,
)
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment

_TERMINAL_PUNCTUATION = re.compile(r"(?:[.!?。！？]+|[-—–]{1,2})[\"'”’）)\]]*$")
_CLAUSE_PUNCTUATION = re.compile(r"[,;:，；：][\"'”’）)\]]*$")
_PUNCTUATION_ONLY = re.compile(r"^[\W_]+$", re.UNICODE)
_UNCONDITIONAL_PAUSE_SECONDS = 1.5
_PUNCTUATED_PAUSE_SECONDS = 0.55
_CLAUSE_DURATION_SECONDS = 10.0
_MAX_SENTENCE_DURATION_SECONDS = 20.0
_MAX_SENTENCE_WORDS = 48


def _is_spacing(word: CanonicalWord) -> bool:
    return word.kind.casefold() == "spacing" or not word.text.strip()


def _is_punctuation(word: CanonicalWord) -> bool:
    return word.kind.casefold() == "punctuation" or bool(
        _PUNCTUATION_ONLY.fullmatch(word.text.strip())
    )


def _render_word_tokens(words: Sequence[CanonicalWord]) -> str:
    if any(_is_spacing(word) for word in words):
        return "".join(word.text for word in words).strip()
    rendered = ""
    for word in words:
        text = word.text
        if not rendered or _is_punctuation(word) or text[:1] in "'’”)]}，。！？；：,.!?;:%":
            rendered += text
        else:
            rendered += " " + text
    return rendered.strip()


def sentence_segments_from_words(
    words: Sequence[CanonicalWord],
) -> list[CanonicalSegment]:
    """Derive readable sentence units from immutable word evidence.

    Provider speaker turns are often minutes long.  This derived layer keeps
    their exact words, speaker ids and word timestamps while adding only
    deterministic punctuation/pause boundaries for playback and reading.
    """

    timed_words = [
        word for word in words if word.start_seconds is not None and word.end_seconds is not None
    ]
    if not timed_words:
        return []

    segments: list[CanonicalSegment] = []
    current: list[CanonicalWord] = []
    current_speaker: str | None = None
    lexical_count = 0
    previous_lexical_end: float | None = None

    def flush(count: int | None = None) -> None:
        nonlocal current, current_speaker, lexical_count
        flushed = current if count is None else current[:count]
        remainder = [] if count is None else current[count:]
        content = [word for word in flushed if not _is_spacing(word)]
        text = _render_word_tokens(flushed)
        if text and content:
            start = content[0].start_seconds
            end = content[-1].end_seconds
            if start is not None and end is not None and end >= start:
                confidence_values = [
                    word.confidence for word in content if word.confidence is not None
                ]
                segments.append(
                    CanonicalSegment(
                        start_seconds=start,
                        end_seconds=end,
                        text=text,
                        speaker=current_speaker,
                        confidence=(
                            sum(confidence_values) / len(confidence_values)
                            if confidence_values
                            else None
                        ),
                    )
                )
        current = list(remainder)
        while current and _is_spacing(current[0]):
            current.pop(0)
        remaining_content = [word for word in current if not _is_spacing(word)]
        current_speaker = remaining_content[0].speaker if remaining_content else None
        lexical_count = sum(1 for word in remaining_content if not _is_punctuation(word))

    def preferred_hard_boundary() -> int | None:
        lexical_seen = 0
        candidate: int | None = None
        for index, item in enumerate(current):
            if not _is_spacing(item) and not _is_punctuation(item):
                lexical_seen += 1
            if lexical_seen >= 12 and _CLAUSE_PUNCTUATION.search(item.text.strip()):
                candidate = index + 1
        return candidate

    for word in timed_words:
        spacing = _is_spacing(word)
        punctuation = _is_punctuation(word)
        if spacing and not current:
            continue
        word_speaker = word.speaker or current_speaker
        if not spacing:
            gap = (
                max(0.0, float(word.start_seconds) - previous_lexical_end)
                if previous_lexical_end is not None
                else 0.0
            )
            current_text = _render_word_tokens(current)
            speaker_changed = bool(
                current
                and current_speaker is not None
                and word_speaker is not None
                and word_speaker != current_speaker
            )
            pause_boundary = bool(
                current
                and (
                    gap >= _UNCONDITIONAL_PAUSE_SECONDS
                    or (
                        gap >= _PUNCTUATED_PAUSE_SECONDS
                        and bool(
                            _TERMINAL_PUNCTUATION.search(current_text)
                            or _CLAUSE_PUNCTUATION.search(current_text)
                        )
                    )
                )
            )
            if speaker_changed or pause_boundary:
                flush()
            if not current:
                current_speaker = word_speaker

        current.append(word)
        if spacing:
            continue
        if not punctuation:
            lexical_count += 1
        previous_lexical_end = float(word.end_seconds)
        text = _render_word_tokens(current)
        start = next(
            (
                float(item.start_seconds)
                for item in current
                if not _is_spacing(item) and item.start_seconds is not None
            ),
            float(word.start_seconds),
        )
        duration = float(word.end_seconds) - start
        terminal_boundary = bool(_TERMINAL_PUNCTUATION.search(text))
        clause_boundary = bool(
            duration >= _CLAUSE_DURATION_SECONDS and _CLAUSE_PUNCTUATION.search(text)
        )
        hard_boundary = bool(
            duration >= _MAX_SENTENCE_DURATION_SECONDS or lexical_count >= _MAX_SENTENCE_WORDS
        )
        if terminal_boundary or clause_boundary:
            flush()
        elif hard_boundary:
            flush(preferred_hard_boundary())

    flush()
    return segments


def canonical_from_transcript_result(
    result: TranscriptResult,
    request: ASRTranscriptionRequest,
    *,
    provider: str,
) -> CanonicalTranscript:
    """Adapt the existing local result without rewriting or summarizing its text."""

    segments = [
        CanonicalSegment(
            start_seconds=segment.start_seconds,
            end_seconds=segment.end_seconds,
            text=segment.text,
            confidence=segment.confidence,
        )
        for segment in result.segments
    ]
    return CanonicalTranscript(
        provider=provider,
        model=result.model,
        audio_sha256=request.audio_sha256,
        audio_duration_seconds=request.audio_duration_seconds,
        language=result.language,
        text=result.text,
        segments=segments,
        capabilities=ASRCapabilities(segment_timestamps=bool(segments)),
        timestamp_origin=result.timestamp_origin,
        model_version=result.model_version,
    )


def transcript_result_from_canonical(transcript: CanonicalTranscript) -> TranscriptResult:
    """Bridge canonical provider evidence into the unchanged persistence pipeline."""

    if not transcript.segments:
        raise ValueError("the legacy transcript pipeline requires timestamped segments")
    display_segments = sentence_segments_from_words(transcript.words)
    canonical_segments = display_segments or transcript.segments
    has_point_segments = any(s.end_seconds == s.start_seconds for s in canonical_segments)
    segments = [
        TranscriptSegment(
            start_seconds=segment.start_seconds,
            # The legacy reader/index requires a positive interval. A one-ms
            # display window retains point events without claiming ASR duration;
            # immutable canonical/provider evidence keeps the exact equal times.
            end_seconds=max(segment.end_seconds, segment.start_seconds + 0.001),
            text=segment.text,
            speaker=segment.speaker,
            confidence=segment.confidence,
        )
        for segment in canonical_segments
    ]
    return TranscriptResult(
        text=transcript.text,
        language=transcript.language,
        segments=segments,
        backend=transcript.provider,
        model=transcript.model,
        timestamp_origin=(
            "provider_word_sentence_point_display_1ms"
            if has_point_segments
            else transcript.timestamp_origin or "provider_segment"
        ),
        model_version=transcript.model_version,
    )
