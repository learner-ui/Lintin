"""Tingwu result normalization and sanitized response helpers.

This module owns the provider-specific, side-effect-free boundary between the
Alibaba Tingwu response shape and the canonical ASR contracts.  It deliberately
does not create clients, read files, write databases, or perform network I/O;
the adapter in :mod:`podcast_news_lab.asr.tingwu` remains responsible for task
submission and polling orchestration.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRErrorCategory,
    ASRProviderKind,
    ASRTranscriptionRequest,
    CanonicalSegment,
    CanonicalTranscript,
    CanonicalWord,
)
from podcast_news_lab.asr.tingwu_transport import TINGWU_MODEL


def _milliseconds(value: Any) -> float | None:
    if value is None:
        return None
    return float(value) / 1000


def _confidence(value: Any) -> float | None:
    if value is None:
        return None
    confidence = float(value)
    return confidence if 0 <= confidence <= 1 else None


def _timestamp_pair(start: Any, end: Any) -> tuple[float | None, float | None]:
    normalized_start = _milliseconds(start)
    normalized_end = _milliseconds(end)
    if normalized_start is None or normalized_end is None:
        return None, None
    return normalized_start, normalized_end


def normalize_tingwu_transcript(
    raw: Mapping[str, Any],
    request: ASRTranscriptionRequest,
    *,
    task_id: str,
    requested_model: str = TINGWU_MODEL,
) -> CanonicalTranscript:
    """Normalize the documented Paragraph/Speaker/Word response without invention."""

    # Official result schema: paragraph speaker IDs and word timestamps are milliseconds.
    # https://help.aliyun.com/zh/tingwu/voice-transcription
    transcription = raw.get("Transcription")
    root = transcription if isinstance(transcription, Mapping) else raw
    paragraphs = root.get("Paragraphs") or root.get("paragraphs") or []
    if not isinstance(paragraphs, list):
        raise ValueError("Tingwu paragraphs must be a list")

    words: list[CanonicalWord] = []
    segments: list[CanonicalSegment] = []
    text_parts: list[str] = []
    for paragraph in paragraphs:
        if not isinstance(paragraph, Mapping):
            raise ValueError("Tingwu paragraph entries must be objects")
        speaker_value = paragraph.get("SpeakerId", paragraph.get("speaker_id"))
        speaker = None if speaker_value is None else str(speaker_value).strip() or None
        raw_words = paragraph.get("Words") or paragraph.get("words") or []
        if not isinstance(raw_words, list):
            raise ValueError("Tingwu paragraph words must be a list")
        paragraph_words: list[CanonicalWord] = []
        for item in raw_words:
            if not isinstance(item, Mapping):
                raise ValueError("Tingwu word entries must be objects")
            text = str(item.get("Text", item.get("text", "")))
            if not text:
                continue
            start, end = _timestamp_pair(
                item.get("Start", item.get("start")),
                item.get("End", item.get("end")),
            )
            word = CanonicalWord(
                text=text,
                start_seconds=start,
                end_seconds=end,
                speaker=speaker,
                confidence=_confidence(item.get("Confidence", item.get("confidence"))),
            )
            paragraph_words.append(word)
            words.append(word)

        paragraph_text = "".join(word.text for word in paragraph_words).strip()
        if not paragraph_text:
            paragraph_text = str(paragraph.get("Text", paragraph.get("text", ""))).strip()
        if paragraph_text:
            text_parts.append(paragraph_text)

        timed_words = [word for word in paragraph_words if word.start_seconds is not None]
        if timed_words:
            start = timed_words[0].start_seconds
            end = timed_words[-1].end_seconds
        else:
            start, end = _timestamp_pair(
                paragraph.get("Start", paragraph.get("start")),
                paragraph.get("End", paragraph.get("end")),
            )
        if paragraph_text and start is not None and end is not None and end > start:
            segments.append(
                CanonicalSegment(
                    start_seconds=start,
                    end_seconds=end,
                    text=paragraph_text,
                    speaker=speaker,
                )
            )

    text = "\n".join(text_parts).strip()
    audio_info = root.get("AudioInfo") or root.get("audio_info") or {}
    language = audio_info.get("Language") if isinstance(audio_info, Mapping) else None
    has_speaker = any(word.speaker for word in words) or any(
        segment.speaker for segment in segments
    )
    return CanonicalTranscript(
        provider=ASRProviderKind.TINGWU.value,
        model=requested_model,
        request_id=task_id,
        audio_sha256=request.audio_sha256,
        audio_duration_seconds=request.audio_duration_seconds,
        language=None if language is None else str(language),
        text=text,
        segments=segments,
        words=words,
        capabilities=ASRCapabilities(
            speaker_diarization=has_speaker,
            word_timestamps=any(word.start_seconds is not None for word in words),
            segment_timestamps=bool(segments),
        ),
        timestamp_origin="provider_paragraph_word",
    )


def _source_language(language: str | None) -> str:
    normalized = (language or "").strip().lower().replace("-", "_")
    if normalized in {"zh", "zho", "chi", "cmn", "cn"}:
        return "cn"
    if normalized in {"en", "eng"}:
        return "en"
    if normalized in {"zh_en", "zh_en_mixed", "mixed", "fspk"}:
        return "fspk"
    return "auto"


def _code_category(payload: Mapping[str, Any]) -> ASRErrorCategory:
    signal = " ".join(
        str(payload.get(name) or "") for name in ("Code", "Message", "ErrorCode", "ErrorMessage")
    ).lower()
    if any(
        token in signal
        for token in (
            "auth",
            "access denied",
            "accessdenied",
            "accesskey",
            "signature",
            "forbidden",
        )
    ):
        return ASRErrorCategory.AUTHENTICATION
    if any(token in signal for token in ("throttl", "rate", "quota")):
        return ASRErrorCategory.RATE_LIMITED
    if any(token in signal for token in ("invalid", "parameter", "format", "unsupported")):
        return ASRErrorCategory.INVALID_REQUEST
    return ASRErrorCategory.PROVIDER_FAILURE


def _safe_raw_body(raw: Mapping[str, Any]) -> bytes:
    def redact(value: Any) -> Any:
        if isinstance(value, Mapping):
            return {str(key): redact(item) for key, item in value.items()}
        if isinstance(value, list):
            return [redact(item) for item in value]
        if isinstance(value, str) and value.lower().startswith(("http://", "https://")):
            return "[REDACTED_URL]"
        return value

    return json.dumps(
        redact(raw),
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")


__all__ = ["normalize_tingwu_transcript"]
