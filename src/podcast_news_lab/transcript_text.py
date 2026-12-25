from __future__ import annotations

import re
from bisect import bisect_right
from collections.abc import Callable, Mapping, Sequence
from difflib import SequenceMatcher
from typing import Any

# Character-level diffs become the dominant cost once an AI-corrected transcript
# reaches a few tens of thousands of normalized characters. Keep the exact path
# for ordinary episodes and use overlapping n-gram anchors plus bounded local
# refinement for long episodes. Overlap lets an insertion shift the raw stream
# without invalidating every later fixed-size block.
_LONG_ALIGNMENT_THRESHOLD = 24_000
_ALIGNMENT_NGRAM_SIZE = 8
_ALIGNMENT_LOCAL_CONTEXT = 128
_ALIGNMENT_LOCAL_REFINEMENT_LIMIT = 4_000
_ALIGNMENT_MAX_LOCAL_REFINEMENT_CHARS = 750_000

_NON_WORD_RE = re.compile(r"[\W_]+", flags=re.UNICODE)
_SENTENCE_CHUNK_RE = re.compile(r"[^。！？!?]+[。！？!?]?")
_ABBREV_DOT_RE = re.compile(
    r"\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|e\.g|i\.e)\.",
    flags=re.IGNORECASE,
)
_ENGLISH_SPLIT_RE = re.compile(
    r"(?<=[.!?])\s+(?=[A-Z0-9\"'“‘(\[])|(?<=[;])\s+(?=[A-Z])"
)
_CJK_CHAR_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
_CLAUSE_RE = re.compile(r"[^，；：]+[，；：]?")


def parse_markdown_sections(markdown: str) -> tuple[str, list[dict[str, Any]]]:
    """Parse the faithful transcript markdown without treating metadata as content."""
    title = ""
    sections: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    paragraph: list[str] = []

    def flush_paragraph() -> None:
        nonlocal paragraph
        if current is not None and paragraph:
            text = " ".join(item.strip() for item in paragraph if item.strip())
            if text:
                current["paragraphs"].append(text)
        paragraph = []

    for raw_line in markdown.splitlines():
        line = raw_line.strip()
        if line.startswith("# ") and not title:
            title = line[2:].strip()
            continue
        if line.startswith("### "):
            flush_paragraph()
            current = {"title": line[4:].strip(), "paragraphs": []}
            sections.append(current)
            continue
        if line.startswith((">", "## ")):
            continue
        if not line:
            flush_paragraph()
            continue
        if current is None:
            current = {"title": "开场", "paragraphs": []}
            sections.append(current)
        paragraph.append(line)
    flush_paragraph()
    return title, sections


def speaker_for_interval(
    start_seconds: float,
    end_seconds: float,
    speaker_turns: list[dict[str, Any]],
) -> str | None:
    """Choose the speaker with the greatest overlap with a timed interval."""
    best_speaker: str | None = None
    best_overlap = 0.0
    for turn in speaker_turns:
        overlap = min(end_seconds, float(turn["end_seconds"])) - max(
            start_seconds, float(turn["start_seconds"])
        )
        if overlap > best_overlap:
            best_overlap = overlap
            best_speaker = str(turn["speaker"])
    return best_speaker


def build_interval_speaker_lookup(
    speaker_turns: Sequence[Mapping[str, Any]],
) -> Callable[[float, float], str | None]:
    """Index speaker turns by prefix max end time to avoid scanning non-overlapping turns."""
    starts: list[float] = []
    ends: list[float] = []
    prefix_max_ends: list[float] = []
    speakers: list[str] = []
    monotonic_starts = True
    for turn in speaker_turns:
        raw_speaker = turn.get("speaker")
        if not raw_speaker:
            continue
        start = float(turn["start_seconds"])
        end = float(turn["end_seconds"])
        if starts and start < starts[-1]:
            monotonic_starts = False
        starts.append(start)
        ends.append(end)
        speakers.append(str(raw_speaker))
        prefix_max_ends.append(
            end if not prefix_max_ends or end > prefix_max_ends[-1] else prefix_max_ends[-1]
        )
    count = len(starts)
    if count == 0:
        return lambda _start, _end: None

    def lookup(start_seconds: float, end_seconds: float) -> str | None:
        first = bisect_right(prefix_max_ends, start_seconds)
        best_speaker: str | None = None
        best_overlap = 0.0
        for idx in range(first, count):
            turn_start = starts[idx]
            if monotonic_starts and turn_start >= end_seconds:
                break
            overlap = min(end_seconds, ends[idx]) - max(start_seconds, turn_start)
            if overlap > best_overlap:
                best_overlap = overlap
                best_speaker = speakers[idx]
        return best_speaker

    return lookup


def _build_midpoint_speaker_lookup(
    raw_ranges: Sequence[Mapping[str, Any]],
) -> Callable[[float], Any]:
    """Preserve exact first-match midpoint speaker semantics in O(log N) via prefix max ends."""
    starts: list[float] = []
    ends: list[float] = []
    prefix_max_ends: list[float] = []
    speakers: list[Any] = []
    monotonic_starts = True
    has_speaker = False
    for item in raw_ranges:
        segment = item["segment"]
        start = float(segment["start_seconds"])
        end = float(segment["end_seconds"])
        speaker = segment.get("speaker")
        if speaker is not None:
            has_speaker = True
        if starts and start < starts[-1]:
            monotonic_starts = False
        starts.append(start)
        ends.append(end)
        speakers.append(speaker)
        prefix_max_ends.append(
            end if not prefix_max_ends or end > prefix_max_ends[-1] else prefix_max_ends[-1]
        )
    count = len(starts)
    if count == 0 or not has_speaker:
        return lambda _midpoint: None

    if monotonic_starts:

        def lookup_monotonic(midpoint: float) -> Any:
            idx = bisect_right(prefix_max_ends, midpoint)
            if idx < count and starts[idx] <= midpoint:
                return speakers[idx]
            return None

        return lookup_monotonic

    def lookup_general(midpoint: float) -> Any:
        idx = bisect_right(prefix_max_ends, midpoint)
        for pos in range(idx, count):
            if starts[pos] <= midpoint < ends[pos]:
                return speakers[pos]
        return None

    return lookup_general


def build_timed_transcript_sentences(
    sections: list[dict[str, Any]],
    segments: list[dict[str, Any]],
    outline: list[dict[str, Any]] | None = None,
    speaker_turns: list[dict[str, Any]] | None = None,
    *,
    word_timestamps: Sequence[dict[str, Any]] = (),
) -> list[dict[str, Any]]:
    """Align faithful corrected sentences to preserved raw ASR timestamps."""
    if not sections or not segments:
        return []

    heading_times = {
        str(item.get("title") or ""): (
            item.get("start_seconds"),
            item.get("end_seconds"),
        )
        for item in outline or []
        if item.get("start_seconds") is not None
    }
    units: list[dict[str, Any]] = []
    for section_index, section in enumerate(sections):
        heading = str(section.get("title") or "").strip()
        if heading != "开场" and heading in heading_times:
            start, end = heading_times[heading]
            units.append(
                {
                    "text": heading,
                    "kind": "heading",
                    "fixed_start": start,
                    "fixed_end": end,
                }
            )
        for paragraph_index, paragraph in enumerate(section.get("paragraphs") or []):
            units.extend(
                {
                    "text": sentence.strip(),
                    "kind": "sentence",
                    "paragraph_id": f"{section_index}:{paragraph_index}",
                    "fixed_start": None,
                    "fixed_end": None,
                }
                for sentence in (
                    split_transcript_playback_clauses(str(paragraph))
                    if word_timestamps
                    else split_transcript_sentences(str(paragraph))
                )
                if sentence.strip()
            )

    corrected_parts: list[str] = []
    corrected_cursor = 0
    usable_units: list[dict[str, Any]] = []
    for unit in units:
        normalized = _alignment_text(str(unit["text"]))
        if not normalized:
            continue
        usable_units.append(
            {
                **unit,
                "corrected_start": corrected_cursor,
                "corrected_end": corrected_cursor + len(normalized),
            }
        )
        corrected_cursor += len(normalized)
        corrected_parts.append(normalized)

    raw_parts: list[str] = []
    raw_ranges: list[dict[str, Any]] = []
    raw_cursor = 0
    for segment in word_timestamps or segments:
        normalized = _alignment_text(str(segment.get("text") or ""))
        if not normalized:
            continue
        raw_ranges.append(
            {
                "start": raw_cursor,
                "end": raw_cursor + len(normalized),
                "segment": segment,
            }
        )
        raw_cursor += len(normalized)
        raw_parts.append(normalized)

    corrected_stream = "".join(corrected_parts)
    raw_stream = "".join(raw_parts)
    if not corrected_stream or not raw_stream:
        return []
    corrected_to_raw = _build_corrected_to_raw_mapper(corrected_stream, raw_stream)
    if word_timestamps:
        usable_units = _split_at_spoken_turns(usable_units, raw_ranges, corrected_to_raw)
    raw_to_time = _build_raw_to_time_mapper(raw_ranges, snap_to_words=bool(word_timestamps))
    turn_speaker_lookup = build_interval_speaker_lookup(speaker_turns or ())
    midpoint_speaker_lookup = _build_midpoint_speaker_lookup(raw_ranges)
    segment_speaker_lookup = build_interval_speaker_lookup(segments)

    result: list[dict[str, Any]] = []
    for index, unit in enumerate(usable_units, start=1):
        mapped_start = raw_to_time(
            corrected_to_raw(int(unit["corrected_start"])),
            end_boundary=False,
        )
        mapped_end = raw_to_time(
            corrected_to_raw(int(unit["corrected_end"])),
            end_boundary=True,
        )
        start_seconds = float(mapped_start if unit["fixed_start"] is None else unit["fixed_start"])
        end_seconds = float(mapped_end if unit["fixed_end"] is None else unit["fixed_end"])
        end_seconds = max(start_seconds + 0.05, end_seconds)
        speaker = turn_speaker_lookup(start_seconds, end_seconds)
        if speaker is None:
            midpoint = (start_seconds + end_seconds) / 2
            speaker = midpoint_speaker_lookup(midpoint)
        if speaker is None:
            speaker = segment_speaker_lookup(start_seconds, end_seconds)
        result.append(
            {
                "id": index,
                "start_seconds": round(start_seconds, 3),
                "end_seconds": round(end_seconds, 3),
                "text": unit["text"],
                "speaker": speaker,
                "kind": unit["kind"],
                "source": "transcript_corrected",
                "paragraph_id": unit.get("paragraph_id"),
            }
        )
    return result


def _split_at_spoken_turns(
    units: list[dict[str, Any]],
    raw_ranges: list[dict[str, Any]],
    corrected_to_raw: Callable[[int], float],
) -> list[dict[str, Any]]:
    """A punctuation repair must not join speakers or bridge a long silence."""
    boundaries: list[int] = []
    for previous, current in zip(raw_ranges, raw_ranges[1:], strict=False):
        left, right = previous["segment"], current["segment"]
        changed_speaker = (
            left.get("speaker") and right.get("speaker") and left["speaker"] != right["speaker"]
        )
        if changed_speaker or float(right["start_seconds"]) - float(left["end_seconds"]) >= 1.5:
            boundaries.append(int(current["start"]))
    if not boundaries:
        return units
    result: list[dict[str, Any]] = []
    for unit in units:
        if unit["kind"] != "sentence":
            result.append(unit)
            continue
        start, end = int(unit["corrected_start"]), int(unit["corrected_end"])
        raw_start, raw_end = corrected_to_raw(start), corrected_to_raw(end)
        cuts = [start]
        for boundary in boundaries[bisect_right(boundaries, raw_start) :]:
            if boundary >= raw_end:
                break
            low, high = start, end
            while low < high:
                mid = (low + high) // 2
                if corrected_to_raw(mid) < boundary:
                    low = mid + 1
                else:
                    high = mid
            if start < low < end and low != cuts[-1]:
                cuts.append(low)
        cuts.append(end)
        text = str(unit["text"])
        offsets = [index for index, char in enumerate(text) for _ in _alignment_text(char)]
        positions = [0, *(offsets[cut - start] for cut in cuts[1:-1]), len(text)]
        for index, (left, right) in enumerate(zip(positions, positions[1:], strict=False)):
            result.append(
                {
                    **unit,
                    "text": text[left:right].strip(),
                    "corrected_start": cuts[index],
                    "corrected_end": cuts[index + 1],
                }
            )
    return result


def _build_corrected_to_raw_mapper(
    corrected_stream: str,
    raw_stream: str,
) -> Callable[[int], float]:
    """Map corrected character offsets to raw offsets without quadratic work."""

    if len(corrected_stream) <= _LONG_ALIGNMENT_THRESHOLD:
        opcodes = SequenceMatcher(
            None,
            corrected_stream,
            raw_stream,
            autojunk=False,
        ).get_opcodes()
        return _mapper_from_opcodes(opcodes, len(corrected_stream), len(raw_stream))

    return _build_long_corrected_to_raw_mapper(
        corrected_stream,
        raw_stream,
    )


def _build_long_corrected_to_raw_mapper(
    corrected_stream: str,
    raw_stream: str,
) -> Callable[[int], float]:
    """Build a bounded mapper for long, mostly-preserved transcript streams."""

    ngram_size = min(_ALIGNMENT_NGRAM_SIZE, len(corrected_stream), len(raw_stream))
    corrected_ngrams = _alignment_ngrams(corrected_stream, ngram_size)
    raw_ngrams = _alignment_ngrams(raw_stream, ngram_size)
    coarse_opcodes = SequenceMatcher(
        None,
        corrected_ngrams,
        raw_ngrams,
        # Repeated n-grams are not useful anchors. The heuristic keeps a
        # pathological repetitive transcript bounded.
        autojunk=True,
    ).get_opcodes()

    corrected_length = len(corrected_stream)
    raw_length = len(raw_stream)
    anchors: list[tuple[int, int]] = [(0, 0)]
    local_windows: list[tuple[int, int, Callable[[int], float]]] = []
    remaining_local_chars = _ALIGNMENT_MAX_LOCAL_REFINEMENT_CHARS

    for tag, corrected_start, corrected_end, raw_start, raw_end in coarse_opcodes:
        if tag == "equal":
            # Token boundaries, rather than the n-gram look-ahead boundary,
            # preserve insertion/deletion points as duplicate corrected
            # anchors (for example (offset, raw_before) and (offset, raw_after)).
            anchors.extend(((corrected_start, raw_start), (corrected_end, raw_end)))
            continue

        window_corrected_start = max(0, corrected_start - _ALIGNMENT_LOCAL_CONTEXT)
        window_corrected_end = min(
            corrected_length,
            corrected_end + ngram_size - 1 + _ALIGNMENT_LOCAL_CONTEXT,
        )
        window_raw_start = max(0, raw_start - _ALIGNMENT_LOCAL_CONTEXT)
        window_raw_end = min(
            raw_length,
            raw_end + ngram_size - 1 + _ALIGNMENT_LOCAL_CONTEXT,
        )
        window_size = (
            window_corrected_end - window_corrected_start + window_raw_end - window_raw_start
        )
        if window_size > _ALIGNMENT_LOCAL_REFINEMENT_LIMIT or window_size > remaining_local_chars:
            continue

        local_opcodes = SequenceMatcher(
            None,
            corrected_stream[window_corrected_start:window_corrected_end],
            raw_stream[window_raw_start:window_raw_end],
            autojunk=False,
        ).get_opcodes()
        local_mapper = _mapper_from_opcodes(
            local_opcodes,
            window_corrected_end - window_corrected_start,
            window_raw_end - window_raw_start,
        )
        core_start = corrected_start
        # Insertions and deletions have a zero-width core. Include one n-gram
        # after the edit so the post-edit anchor gets the shifted raw offset.
        core_end = min(corrected_length, max(corrected_end, corrected_start + ngram_size))
        local_windows.append(
            (
                core_start,
                core_end,
                _shift_mapper(local_mapper, window_corrected_start, window_raw_start),
            )
        )
        remaining_local_chars -= window_size

    anchors.append((corrected_length, raw_length))
    global_mapper = _mapper_from_anchors(anchors, corrected_length, raw_length)
    return _mapper_with_local_windows(global_mapper, local_windows, corrected_length)


def _mapper_with_local_windows(
    fallback: Callable[[int], float],
    windows: Sequence[tuple[int, int, Callable[[int], float]]],
    corrected_length: int,
) -> Callable[[int], float]:
    """Prefer exact bounded mappings around coarse diff regions."""

    ordered = sorted(windows, key=lambda item: (item[0], item[1]))
    starts = [item[0] for item in ordered]

    def mapper(offset: int) -> float:
        clamped = min(corrected_length, max(0, offset))
        candidate_index = bisect_right(starts, clamped) - 1
        candidates: list[tuple[int, int, Callable[[int], float]]] = []
        for index in range(candidate_index, -1, -1):
            window = ordered[index]
            if window[1] < clamped:
                break
            if window[0] <= clamped:
                candidates.append(window)
        if candidates:
            _, _, local_mapper = min(
                candidates,
                key=lambda item: (item[1] - item[0], -item[0]),
            )
            return local_mapper(clamped)
        return fallback(clamped)

    return mapper


def _mapper_from_anchors(
    anchors: Sequence[tuple[int, int]],
    corrected_length: int,
    raw_length: int,
) -> Callable[[int], float]:
    """Interpolate monotonic raw offsets while retaining zero-width edits."""

    ordered: list[tuple[int, int]] = []
    for corrected_offset, raw_offset in sorted(anchors):
        corrected_offset = min(corrected_length, max(0, corrected_offset))
        raw_offset = min(raw_length, max(0, raw_offset))
        if ordered:
            if raw_offset < ordered[-1][1]:
                continue
            if corrected_offset == ordered[-1][0] and raw_offset == ordered[-1][1]:
                continue
        ordered.append((corrected_offset, raw_offset))
    if not ordered or ordered[0] != (0, 0):
        ordered.insert(0, (0, 0))
    if ordered[-1] != (corrected_length, raw_length):
        ordered.append((corrected_length, raw_length))

    starts = [item[0] for item in ordered]

    def mapper(offset: int) -> float:
        clamped = min(corrected_length, max(0, offset))
        index = max(0, bisect_right(starts, clamped) - 1)
        if index >= len(ordered) - 1:
            return float(ordered[-1][1])
        corrected_start, raw_start = ordered[index]
        corrected_end, raw_end = ordered[index + 1]
        if corrected_end == corrected_start:
            return float(raw_end)
        ratio = (clamped - corrected_start) / (corrected_end - corrected_start)
        return raw_start + ratio * (raw_end - raw_start)

    return mapper


def _mapper_from_opcodes(
    opcodes: Sequence[tuple[str, int, int, int, int]],
    corrected_length: int,
    raw_length: int,
) -> Callable[[int], float]:
    spans = [
        (start, end, raw_start, raw_end, None) for _, start, end, raw_start, raw_end in opcodes
    ]
    return _mapper_from_spans(spans, corrected_length, raw_length)


def _mapper_from_spans(
    spans: Sequence[tuple[int, int, int, int, list[tuple[str, int, int, int, int]] | None]],
    corrected_length: int,
    raw_length: int,
) -> Callable[[int], float]:
    def mapper(offset: int) -> float:
        clamped = min(corrected_length, max(0, offset))
        for corrected_start, corrected_end, raw_start, raw_end, local_opcodes in spans:
            if corrected_start <= clamped <= corrected_end:
                local_offset = clamped - corrected_start
                if local_opcodes is not None:
                    for _, local_start, local_end, local_raw_start, local_raw_end in local_opcodes:
                        if local_start <= local_offset <= local_end:
                            if local_end == local_start:
                                return float(raw_start + local_raw_start)
                            ratio = (local_offset - local_start) / (local_end - local_start)
                            return (
                                raw_start
                                + local_raw_start
                                + ratio * (local_raw_end - local_raw_start)
                            )
                if corrected_end == corrected_start:
                    return float(raw_start)
                ratio = (clamped - corrected_start) / (corrected_end - corrected_start)
                return raw_start + ratio * (raw_end - raw_start)
        return float(raw_length)

    return mapper


def _build_raw_to_time_mapper(
    raw_ranges: Sequence[dict[str, Any]], *, snap_to_words: bool = False
) -> Callable[..., float]:
    """Resolve normalized offsets to segment time with logarithmic lookup."""

    starts = [int(item["start"]) for item in raw_ranges]

    def mapper(offset: float, *, end_boundary: bool) -> float:
        if not raw_ranges:
            return 0.0
        index = max(0, bisect_right(starts, offset) - 1)
        item = raw_ranges[index]
        range_start = float(item["start"])
        range_end = float(item["end"])
        if end_boundary and index > 0 and offset <= range_start:
            item = raw_ranges[index - 1]
            range_start = float(item["start"])
            range_end = float(item["end"])
        elif not end_boundary and offset >= range_end and index + 1 < len(raw_ranges):
            item = raw_ranges[index + 1]
            range_start = float(item["start"])
            range_end = float(item["end"])
        segment = item["segment"]
        ratio = (
            0.0 if range_end == range_start else (offset - range_start) / (range_end - range_start)
        )
        start_seconds = float(segment["start_seconds"])
        end_seconds = float(segment["end_seconds"])
        if snap_to_words:
            return end_seconds if end_boundary else start_seconds
        return start_seconds + min(1.0, max(0.0, ratio)) * (end_seconds - start_seconds)

    return mapper


def _alignment_ngrams(value: str, size: int) -> list[str]:
    return [value[index : index + size] for index in range(len(value) - size + 1)]


def _shift_mapper(
    mapper: Callable[[int], float], corrected_start: int, raw_start: int
) -> Callable[[int], float]:
    def shifted(offset: int) -> float:
        return raw_start + mapper(offset - corrected_start)

    return shifted


def split_transcript_sentences(value: str) -> list[str]:
    """Split display sentences without breaking English decimals or abbreviations."""

    parts: list[str] = []
    # Chinese/Japanese/Korean terminal marks are reliable even without a
    # following space. Keep the existing no-space behavior for those scripts.
    for chunk in _SENTENCE_CHUNK_RE.findall(value):
        chunk = chunk.strip()
        if not chunk:
            continue
        # English providers normally place whitespace after sentence-ending
        # punctuation. Requiring that whitespace avoids splitting 1.39, v2.0,
        # initials, and domain-like tokens while still exposing each sentence.
        protected = _ABBREV_DOT_RE.sub(
            lambda match: match.group(0).replace(".", "<TRANSCRIPT_DOT>"),
            chunk,
        )
        english_parts = _ENGLISH_SPLIT_RE.split(protected)
        parts.extend(
            part.replace("<TRANSCRIPT_DOT>", ".").strip() for part in english_parts if part.strip()
        )
    return parts


def split_transcript_playback_clauses(value: str) -> list[str]:
    """Keep sentences intact as text, while exposing natural spoken clause anchors."""
    result: list[str] = []
    for sentence in split_transcript_sentences(value):
        # English sentence punctuation already preserves decimals and names.
        if not _CJK_CHAR_RE.search(sentence):
            result.append(sentence)
            continue
        clauses = _CLAUSE_RE.findall(sentence)
        pending = ""
        for index, clause in enumerate(clauses):
            pending += clause
            size = len(_alignment_text(pending))
            next_size = len(_alignment_text(clauses[index + 1])) if index + 1 < len(clauses) else 0
            # Retain short lead-ins (“9月8日，”“他表示，”) with the next clause.
            # Enumerations using 、 and English product/decimal tokens stay whole.
            if (size >= 14 and next_size >= 7) or size + next_size > 42:
                result.append(pending.strip())
                pending = ""
        if pending.strip():
            result.append(pending.strip())
    return result


def _alignment_text(value: str) -> str:
    return _NON_WORD_RE.sub("", value).casefold()
