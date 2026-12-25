from __future__ import annotations

import random

from podcast_news_lab.transcript_text import _build_midpoint_speaker_lookup


def lookup_for(intervals):
    return _build_midpoint_speaker_lookup(
        [
            {"segment": {"start_seconds": start, "end_seconds": end, "speaker": speaker}}
            for start, end, speaker in intervals
        ]
    )


def test_midpoint_lookup_keeps_first_match_boundaries_gaps_and_missing_speakers():
    intervals = [(0, 1, "A"), (1, 4, None), (2, 3, "B"), (5, 6, "C")]
    lookup = lookup_for(intervals)
    assert [lookup(point) for point in [-1, 0, 0.5, 1, 2.5, 4, 4.5, 5, 6]] == [
        None,
        "A",
        "A",
        None,
        None,
        None,
        None,
        "C",
        None,
    ]
    assert lookup_for([])(0) is None


def test_indexed_midpoints_match_the_original_first_interval_rule():
    rng = random.Random(754)
    for ordered in [True, False]:
        intervals = [
            (rng.randrange(0, 100), rng.randrange(1, 25), rng.choice(["A", "B", None]))
            for _ in range(200)
        ]
        intervals = [(start, start + duration, speaker) for start, duration, speaker in intervals]
        if ordered:
            intervals.sort(key=lambda interval: interval[0])
        lookup = lookup_for(intervals)
        for point in [index / 2 for index in range(-2, 260)]:
            expected = next(
                (speaker for start, end, speaker in intervals if start <= point < end), None
            )
            assert lookup(point) == expected
