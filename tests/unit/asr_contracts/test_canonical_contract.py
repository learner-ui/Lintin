from __future__ import annotations

import json

import pytest
from pydantic import ValidationError

from podcast_news_lab.asr.contracts import (
    CanonicalSegment,
    CanonicalTranscript,
    CanonicalWord,
    build_asr_job_identity,
)
from podcast_news_lab.asr.elevenlabs import (
    normalize_elevenlabs_transcript,
)
from podcast_news_lab.asr.normalizer import (
    sentence_segments_from_words,
    transcript_result_from_canonical,
)

from .support import FIXTURES, request


def test_word_evidence_derives_sentence_and_pause_units_without_changing_text() -> None:
    words = [
        CanonicalWord(text="With", start_seconds=0.0, end_seconds=0.2, speaker="speaker_1"),
        CanonicalWord(
            text=" ", start_seconds=0.2, end_seconds=0.22, speaker="speaker_1", kind="spacing"
        ),
        CanonicalWord(text="generative", start_seconds=0.22, end_seconds=0.5, speaker="speaker_1"),
        CanonicalWord(
            text=" ", start_seconds=0.5, end_seconds=0.52, speaker="speaker_1", kind="spacing"
        ),
        CanonicalWord(text="AI,", start_seconds=0.52, end_seconds=0.8, speaker="speaker_1"),
        CanonicalWord(
            text=" ", start_seconds=0.8, end_seconds=1.2, speaker="speaker_1", kind="spacing"
        ),
        CanonicalWord(text="um,", start_seconds=1.52, end_seconds=1.8, speaker="speaker_1"),
        CanonicalWord(
            text=" ", start_seconds=1.8, end_seconds=1.82, speaker="speaker_1", kind="spacing"
        ),
        CanonicalWord(text="I", start_seconds=1.82, end_seconds=1.9, speaker="speaker_1"),
        CanonicalWord(
            text=" ", start_seconds=1.9, end_seconds=1.92, speaker="speaker_1", kind="spacing"
        ),
        CanonicalWord(text="agree.", start_seconds=1.92, end_seconds=2.3, speaker="speaker_1"),
        CanonicalWord(
            text=" ", start_seconds=2.3, end_seconds=2.6, speaker="speaker_1", kind="spacing"
        ),
        CanonicalWord(text="Hi.", start_seconds=2.7, end_seconds=2.9, speaker="speaker_0"),
    ]

    segments = sentence_segments_from_words(words)

    assert [segment.text for segment in segments] == [
        "With generative AI,",
        "um, I agree.",
        "Hi.",
    ]
    assert [segment.start_seconds for segment in segments] == [0.0, 1.52, 2.7]
    assert [segment.end_seconds for segment in segments] == [0.8, 2.3, 2.9]
    assert [segment.speaker for segment in segments] == [
        "speaker_1",
        "speaker_1",
        "speaker_0",
    ]


def test_word_evidence_prefers_a_late_clause_boundary_before_the_hard_limit() -> None:
    words = [
        CanonicalWord(
            text=f"word{index}{',' if index == 10 else '.' if index == 15 else ''}",
            start_seconds=float(index),
            end_seconds=float(index) + 0.4,
            speaker="speaker_0",
        )
        for index in range(16)
    ]

    segments = sentence_segments_from_words(words)

    assert [segment.text for segment in segments] == [
        "word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10,",
        "word11 word12 word13 word14 word15.",
    ]
    assert [segment.start_seconds for segment in segments] == [0.0, 11.0]


def test_word_evidence_rewinds_a_hard_limit_to_the_latest_clause_boundary() -> None:
    words = [
        CanonicalWord(
            text=f"word{index}{',' if index == 30 else '.' if index == 49 else ''}",
            start_seconds=index / 10,
            end_seconds=index / 10 + 0.05,
            speaker="speaker_0",
        )
        for index in range(50)
    ]

    segments = sentence_segments_from_words(words)

    assert len(segments) == 2
    assert segments[0].text.endswith("word30,")
    assert segments[0].end_seconds == 3.05
    assert segments[1].text.startswith("word31 ")
    assert segments[1].text.endswith("word49.")


def test_canonical_bridge_persists_sentence_units_but_keeps_provider_turns_immutable(
    tmp_path,
) -> None:
    raw = json.loads((FIXTURES / "elevenlabs_scribe_v2_multispeaker.json").read_text())
    transcript = normalize_elevenlabs_transcript(raw, request(tmp_path))
    provider_segments = [segment.model_dump() for segment in transcript.segments]

    restored = transcript_result_from_canonical(transcript)

    assert [segment.text for segment in restored.segments] == [
        "欢迎来到星河电台。",
        "今天我们讨论月球种子实验。",
    ]
    assert [segment.model_dump() for segment in transcript.segments] == provider_segments


def test_canonical_transcript_rejects_reordered_segments() -> None:
    with pytest.raises(ValidationError, match="ordered by start_seconds"):
        CanonicalTranscript(
            provider="fixture",
            model="fixture-model",
            audio_sha256="b" * 64,
            audio_duration_seconds=10,
            language="zh",
            text="第一句第二句",
            segments=[
                CanonicalSegment(start_seconds=5, end_seconds=6, text="第二句"),
                CanonicalSegment(start_seconds=1, end_seconds=2, text="第一句"),
            ],
            capabilities={"segment_timestamps": True},
        )


def test_canonical_transcript_rejects_credentials_and_raw_payload() -> None:
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        CanonicalTranscript.model_validate(
            {
                "provider": "fixture",
                "model": "fixture-model",
                "audio_sha256": "c" * 64,
                "audio_duration_seconds": 10,
                "text": "忠实原句",
                "api_key": "must-not-enter-domain-dto",
                "raw_provider_payload": {"text": "忠实原句"},
            }
        )


def test_asr_job_identity_is_stable_and_rejects_credentials(tmp_path) -> None:
    transcript_request = request(tmp_path)
    first = build_asr_job_identity(
        transcript_request,
        provider="elevenlabs",
        model="scribe_v2",
        provider_options={"diarize": True, "timestamps_granularity": "word"},
    )
    repeated = build_asr_job_identity(
        transcript_request,
        provider="elevenlabs",
        model="scribe_v2",
        provider_options={"timestamps_granularity": "word", "diarize": True},
    )
    changed = build_asr_job_identity(
        transcript_request,
        provider="elevenlabs",
        model="scribe_v2.1",
        provider_options={"diarize": True, "timestamps_granularity": "word"},
    )

    assert first == repeated
    assert first.job_id != changed.job_id
    assert "key" not in first.model_dump_json().lower()
    with pytest.raises(ValueError, match="must not contain credentials"):
        build_asr_job_identity(
            transcript_request,
            provider="elevenlabs",
            model="scribe_v2",
            provider_options={"provider_credential_id": "must-not-be-hashed"},
        )
