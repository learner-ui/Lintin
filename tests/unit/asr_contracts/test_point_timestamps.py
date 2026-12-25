import pytest

from podcast_news_lab.asr.assemblyai import normalize_assemblyai_transcript
from podcast_news_lab.asr.contracts import CanonicalSegment
from podcast_news_lab.asr.normalizer import transcript_result_from_canonical

from .support import request


def test_point_speaker_turn_survives_normalization_and_reader_projection(tmp_path):
    turns = [(0, 1000, "A", "Hello."), (1000, 1000, "B", "Yes."), (1000, 2000, "A", "Continue.")]
    words = [dict(start=s, end=e, speaker=p, text=t) for s, e, p, t in turns]
    raw = dict(
        id="point-fixture",
        text="Hello. Yes. Continue.",
        words=words,
        utterances=words,
        language_code="en",
    )
    transcript = normalize_assemblyai_transcript(raw, request(tmp_path))
    assert transcript.segments[1].start_seconds == transcript.segments[1].end_seconds == 1
    assert transcript.words[1].end_seconds == 1
    result = transcript_result_from_canonical(transcript)
    assert [s.text for s in result.segments] == ["Hello.", "Yes.", "Continue."]
    assert [s.speaker for s in result.segments] == ["A", "B", "A"]
    assert result.segments[1].end_seconds == 1.001
    assert result.timestamp_origin == "provider_word_sentence_point_display_1ms"
    assert words[1]["end"] == 1000
    raw.pop("utterances")
    without_turns = normalize_assemblyai_transcript(raw, request(tmp_path))
    assert [s.speaker for s in without_turns.segments] == ["A", "B", "A"]


def test_point_at_zero_is_evidence_but_reversed_interval_is_invalid():
    assert CanonicalSegment(start_seconds=0, end_seconds=0, text="Yes").end_seconds == 0
    with pytest.raises(ValueError):
        CanonicalSegment(start_seconds=2, end_seconds=1, text="Invalid")
