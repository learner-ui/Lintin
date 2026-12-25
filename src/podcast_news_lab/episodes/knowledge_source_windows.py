"""Pure source-window construction and strict model-reference resolution."""

import base64
import hashlib
import re
from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import (
    chapter_nodes,
    expand_source_segment_range,
    is_boundary_candidate,
    source_fragment_index,
)

COMPACT_EVIDENCE_UNIT_MAX_NONSPACE_CHARS = 192
COMPACT_GLOBAL_EVIDENCE_MAX_NONSPACE_CHARS = 48_000
COMPACT_GLOBAL_EVIDENCE_MAX_UNITS = 1024


def _indexed_candidate_ids(source_anchors: list[dict[str, Any]]) -> list[str]:
    """Return the stable IDs in the same order as the model-visible catalog."""

    fragments = source_fragment_index(source_anchors)
    candidate_ids: list[str] = []
    for anchor in source_anchors:
        raw_id = anchor.get("segment_id", anchor.get("id"))
        segment_id = str(raw_id or "").strip()
        fragment = fragments.get(segment_id)
        if fragment is not None and is_boundary_candidate(fragment):
            candidate_ids.append(segment_id)
    if candidate_ids != [
        segment_id
        for segment_id in (
            str(anchor.get("segment_id", anchor.get("id")) or "").strip()
            for anchor in source_anchors
        )
        if segment_id in fragments and is_boundary_candidate(fragments[segment_id])
    ]:
        raise ValueError("Indexed source candidate order is inconsistent")
    return candidate_ids


def _indexed_topic_windows(
    plan: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    candidate_only: bool = False,
    explicit_support_ranges: bool = False,
) -> dict[tuple[int, int], list[str]]:
    fragments = source_fragment_index(source_anchors)
    windows: dict[tuple[int, int], list[str]] = {}
    candidate_ids = set(_indexed_candidate_ids(source_anchors)) if candidate_only else None
    for chapter_index, chapter in enumerate(plan["outline"]):
        for topic_index, topic in enumerate(chapter["topics"]):
            source_range = (
                topic.get("support_source_segment_range")
                if explicit_support_ranges
                else topic.get("source_segment_range")
            )
            if source_range is None:
                raise ValueError("Indexed topic window is missing its source range")
            ids = expand_source_segment_range(
                source_range,
                source_anchors,
                field=f"chapter {chapter_index} topic {topic_index} source window",
            )
            if not ids or any(segment_id not in fragments for segment_id in ids):
                raise ValueError("Indexed topic window contains an unknown source fragment")
            if candidate_ids is not None:
                ids = [segment_id for segment_id in ids if segment_id in candidate_ids]
                if not ids:
                    raise ValueError("Indexed topic window contains no usable source candidate")
            windows[(chapter_index, topic_index)] = ids
    return windows


def _indexed_expansion_plan(
    plan: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    global_window_indices: bool = False,
    namespaced_source_tokens: bool = False,
    complete_segments: list[dict[str, Any]] | None = None,
    grouped_source_tokens: bool = False,
    explicit_support_ranges: bool = False,
) -> dict[str, Any]:
    """Build the expansion payload while keeping persistent IDs server-side."""

    fragments = source_fragment_index(source_anchors)
    full_text = (
        complete_source_text(source_anchors, complete_segments) if complete_segments else None
    )
    if complete_segments is not None and full_text is None:
        raise ValueError("Complete source segments cannot be empty")
    windows = _indexed_topic_windows(
        plan,
        source_anchors,
        candidate_only=global_window_indices,
        explicit_support_ranges=explicit_support_ranges,
    )
    catalog_index_by_id = {
        segment_id: index for index, segment_id in enumerate(_indexed_candidate_ids(source_anchors))
    }
    result = deepcopy(dict(plan))
    for chapter_index, chapter in enumerate(result["outline"]):
        chapter.pop("source_segment_id", None)
        chapter.pop("boundary_evidence", None)
        chapter["chapter_index"] = chapter_index
        chapter.pop("source_index", None)
        for topic_index, topic in enumerate(chapter["topics"]):
            topic.pop("source_segment_ids", None)
            topic.pop("source_segment_range", None)
            topic.pop("source_segment_id", None)
            topic.pop("topic_boundary_segment_id", None)
            topic.pop("support_source_segment_range", None)
            topic["topic_index"] = topic_index
            source_rows = (
                _group_source_window_rows(
                    windows[(chapter_index, topic_index)],
                    fragments,
                    full_text,
                )
                if grouped_source_tokens
                else [
                    ([segment_id], full_text[segment_id] if full_text is not None else None)
                    for segment_id in windows[(chapter_index, topic_index)]
                ]
            )
            source_window = [
                {
                    "source_index": (
                        _topic_source_token(chapter_index, topic_index, local_index)
                        if namespaced_source_tokens
                        else catalog_index_by_id[segment_ids[0]]
                        if global_window_indices
                        else local_index
                    ),
                    "start_seconds": fragments[segment_ids[0]]["start_seconds"],
                    "text": source_text
                    if source_text is not None
                    else _bounded_source_text(fragments[segment_ids[0]]),
                    **(
                        {"_source_segment_ids": segment_ids}
                        if grouped_source_tokens
                        else {}
                    ),
                }
                for local_index, (segment_ids, source_text) in enumerate(source_rows)
            ]
            topic["source_window"] = source_window
            topic["allowed_source_indices"] = [item["source_index"] for item in source_window]
    return result


def _group_source_window_rows(
    segment_ids: list[str],
    fragments: Mapping[str, Mapping[str, Any]],
    complete_text: Mapping[str, str] | None,
    *,
    maximum_nonspace_chars: int = 192,
    split_long_segments: bool = False,
) -> list[tuple[list[str], str | None]]:
    """Pack adjacent source fragments into bounded, server-resolvable evidence units."""

    if type(maximum_nonspace_chars) is not int or maximum_nonspace_chars <= 0:
        raise ValueError("Grouped source evidence bound must be a positive integer")
    rows: list[tuple[list[str], str | None]] = []
    current_ids: list[str] = []
    current_text: list[str] = []
    current_length = 0
    for segment_id in segment_ids:
        text = (
            complete_text[segment_id]
            if complete_text is not None
            else _bounded_source_text(fragments[segment_id])
        )
        pieces = (
            _bounded_text_chunks(text, maximum_nonspace_chars)
            if split_long_segments
            else [text if complete_text is not None else text.strip()]
        )
        for piece in pieces:
            text_length = len("".join(piece.split()))
            if current_ids and current_length + text_length > maximum_nonspace_chars:
                rows.append(
                    (
                        current_ids,
                        "".join(current_text)
                        if split_long_segments
                        else " ".join(current_text),
                    )
                )
                current_ids, current_text, current_length = [], [], 0
            if segment_id not in current_ids:
                current_ids.append(segment_id)
            current_text.append(piece)
            current_length += text_length
            if split_long_segments and current_length == maximum_nonspace_chars:
                rows.append((current_ids, "".join(current_text)))
                current_ids, current_text, current_length = [], [], 0
    if current_ids:
        rows.append(
            (
                current_ids,
                "".join(current_text) if split_long_segments else " ".join(current_text),
            )
        )
    return rows


def _bounded_text_chunks(value: str, maximum_nonspace_chars: int) -> list[str]:
    """Split at whitespace when possible, while retaining every source token."""

    if type(maximum_nonspace_chars) is not int or maximum_nonspace_chars <= 0:
        raise ValueError("Grouped source evidence bound must be a positive integer")
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Grouped source evidence cannot contain empty text")

    chunks: list[str] = []
    current = ""
    current_length = 0
    previous_end = 0
    for match in re.finditer(r"\S+", value):
        word_start, word_end = match.span()
        word = match.group(0)
        separator = value[previous_end:word_start]

        # A single long token (common in CJK text, URLs, or identifiers) is
        # the only case where a hard character split is unavoidable.
        if len(word) > maximum_nonspace_chars:
            if current:
                current += separator
                chunks.append(current)
                current = ""
                current_length = 0
            elif chunks:
                chunks[-1] += separator
            else:
                current = separator
            hard_chunks = [
                word[offset : offset + maximum_nonspace_chars]
                for offset in range(0, len(word), maximum_nonspace_chars)
            ]
            if current:
                hard_chunks[0] = current + hard_chunks[0]
                current = ""
            chunks.extend(hard_chunks)
            previous_end = word_end
            continue

        if current and current_length + len(word) > maximum_nonspace_chars:
            current += separator
            chunks.append(current)
            current = word
            current_length = len(word)
        elif current:
            current += separator + word
            current_length += len(word)
        elif chunks:
            chunks[-1] += separator
            current = word
            current_length = len(word)
        else:
            current = separator + word
            current_length = len(word)
        previous_end = word_end

    if current:
        current += value[previous_end:]
        chunks.append(current)
    elif chunks:
        chunks[-1] += value[previous_end:]
    if not chunks:
        raise ValueError("Grouped source evidence cannot contain empty text")
    return chunks


def _v43_token(namespace: str, segment_ids: list[str], text: str, ordinal: int) -> str:
    """Create a short deterministic token that does not expose source ordinals."""

    if namespace not in {"topic", "global"}:
        raise ValueError("Compact evidence token namespace is invalid")
    payload = "|".join(
        (
            "podcast-news-lab:v43",
            namespace,
            str(ordinal),
            *segment_ids,
            text,
        )
    )
    digest = hashlib.blake2s(payload.encode("utf-8"), digest_size=6).digest()
    encoded = base64.b32encode(digest).decode("ascii").rstrip("=").lower()
    return f"{'t' if namespace == 'topic' else 'g'}_{encoded}"


def _v44_token(namespace: str, chapter_index: int, topic_index: int, ordinal: int) -> str:
    """Create a deterministic, enumerable token that is easy to copy from a catalog."""

    if namespace not in {"topic", "global"}:
        raise ValueError("Deterministic evidence token namespace is invalid")
    if any(
        type(value) is not int or value < 0
        for value in (chapter_index, topic_index, ordinal)
    ):
        raise ValueError("Deterministic evidence token coordinates must be nonnegative integers")
    if namespace == "topic":
        return f"t{chapter_index}_{topic_index}_{ordinal}"
    return f"g{ordinal}"


def _global_evidence_selection(
    rows: list[dict[str, Any]],
    *,
    maximum_nonspace_chars: int,
    maximum_units: int,
) -> tuple[list[dict[str, Any]], bool]:
    """Bound duplicated global evidence while retaining every owner topic when possible."""

    if type(maximum_nonspace_chars) is not int or maximum_nonspace_chars <= 0:
        raise ValueError("Global evidence character bound must be a positive integer")
    if type(maximum_units) is not int or maximum_units <= 0:
        raise ValueError("Global evidence unit bound must be a positive integer")
    if not rows:
        raise ValueError("Compact global evidence requires at least one unit")

    def size(row: Mapping[str, Any]) -> int:
        return len("".join(str(row.get("text") or "").split()))

    total = sum(size(row) for row in rows)
    if total <= maximum_nonspace_chars and len(rows) <= maximum_units:
        return rows, False

    by_owner: dict[tuple[int, int], list[dict[str, Any]]] = {}
    for row in rows:
        owner = row.get("_owner_topic")
        if (
            not isinstance(owner, list)
            or len(owner) != 2
            or type(owner[0]) is not int
            or type(owner[1]) is not int
        ):
            raise ValueError("Compact global evidence unit has an invalid owner topic")
        by_owner.setdefault((owner[0], owner[1]), []).append(row)

    selected: list[dict[str, Any]] = []
    used = 0
    for owner_rows in by_owner.values():
        first = owner_rows[0]
        if size(first) > maximum_nonspace_chars:
            raise ValueError("Compact global evidence unit exceeds its character budget")
        selected.append(first)
        used += size(first)
    if used > maximum_nonspace_chars or len(selected) > maximum_units:
        raise ValueError("Global evidence budget cannot retain one unit per owner topic")

    # Add later units round-robin so a long topic does not consume the whole budget.
    cursor = 1
    while len(selected) < maximum_units:
        progress = False
        for owner_rows in by_owner.values():
            if cursor >= len(owner_rows):
                continue
            candidate = owner_rows[cursor]
            candidate_size = size(candidate)
            if used + candidate_size <= maximum_nonspace_chars:
                selected.append(candidate)
                used += candidate_size
                progress = True
        if not progress:
            break
        cursor += 1

    selected.sort(key=lambda row: int(row["_source_order"]))
    return selected, True


def _compact_evidence_expansion_plan(
    plan: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    complete_segments: list[dict[str, Any]],
    topic_max_nonspace_chars: int = COMPACT_EVIDENCE_UNIT_MAX_NONSPACE_CHARS,
    global_max_nonspace_chars: int = COMPACT_GLOBAL_EVIDENCE_MAX_NONSPACE_CHARS,
    global_max_units: int = COMPACT_GLOBAL_EVIDENCE_MAX_UNITS,
    explicit_support_ranges: bool = False,
    complete_global_evidence: bool = False,
) -> dict[str, Any]:
    """Build v43 topic-local and independently tokenized global evidence units."""

    if not isinstance(complete_segments, list) or not complete_segments:
        raise ValueError("Compact evidence requires complete source segments")
    fragments = source_fragment_index(source_anchors)
    full_text = complete_source_text(source_anchors, complete_segments)
    if not full_text:
        raise ValueError("Compact evidence requires nonempty complete source text")
    windows = _indexed_topic_windows(
        plan,
        source_anchors,
        explicit_support_ranges=explicit_support_ranges,
    )
    source_order = [
        str(anchor.get("segment_id", anchor.get("id")) or "").strip()
        for anchor in source_anchors
        if str(anchor.get("segment_id", anchor.get("id")) or "").strip() in fragments
    ]
    source_positions = {segment_id: index for index, segment_id in enumerate(source_order)}
    result = deepcopy(dict(plan))
    global_units: list[dict[str, Any]] = []
    topic_token_seen: set[str] = set()
    global_token_seen: set[str] = set()
    global_ordinal = 0
    topic_ordinal = 0

    for chapter_index, chapter in enumerate(result["outline"]):
        chapter.pop("source_segment_id", None)
        chapter.pop("boundary_evidence", None)
        chapter["chapter_index"] = chapter_index
        chapter.pop("source_index", None)
        for topic_index, topic in enumerate(chapter["topics"]):
            topic.pop("source_segment_ids", None)
            topic.pop("source_segment_range", None)
            topic.pop("source_segment_id", None)
            topic.pop("topic_boundary_segment_id", None)
            topic.pop("support_source_segment_range", None)
            topic["topic_index"] = topic_index
            segment_ids = windows[(chapter_index, topic_index)]
            topic_rows = _group_source_window_rows(
                segment_ids,
                fragments,
                full_text,
                maximum_nonspace_chars=topic_max_nonspace_chars,
                split_long_segments=True,
            )
            if not topic_rows:
                raise ValueError("Compact topic evidence requires at least one unit")
            source_window: list[dict[str, Any]] = []
            for unit_index, (unit_ids, unit_text) in enumerate(topic_rows):
                token = _v43_token("topic", unit_ids, unit_text or "", unit_index)
                if token in topic_token_seen or token in global_token_seen:
                    raise ValueError("Compact evidence tokens must be unique")
                topic_token_seen.add(token)
                row = {
                    "source_index": token,
                    "start_seconds": fragments[unit_ids[0]]["start_seconds"],
                    "text": unit_text,
                    "_source_segment_ids": list(unit_ids),
                    "_source_order": source_positions[unit_ids[0]],
                    "_unit_order": topic_ordinal,
                    "_owner_topic": [chapter_index, topic_index],
                }
                topic_ordinal += 1
                source_window.append(row)

            # Global units are regrouped independently, so their token identity
            # and boundaries cannot be confused with topic-local selections.
            global_rows = _group_source_window_rows(
                segment_ids,
                fragments,
                full_text,
                maximum_nonspace_chars=topic_max_nonspace_chars,
                # A global citation must keep each complete source segment
                # contiguous; only the boundary between segments is packed.
                split_long_segments=False,
            )
            for unit_ids, unit_text in global_rows:
                token = _v43_token("global", unit_ids, unit_text or "", global_ordinal)
                global_ordinal += 1
                if token in topic_token_seen or token in global_token_seen:
                    raise ValueError("Compact evidence tokens must be unique")
                global_token_seen.add(token)
                global_units.append(
                    {
                        "source_index": token,
                        "start_seconds": fragments[unit_ids[0]]["start_seconds"],
                        "text": unit_text,
                        "_source_segment_ids": list(unit_ids),
                        "_source_order": source_positions[unit_ids[0]],
                        "_unit_order": global_ordinal - 1,
                        "_owner_topic": [chapter_index, topic_index],
                    }
                )
            topic["source_window"] = source_window
            topic["allowed_source_indices"] = [
                row["source_index"] for row in source_window
            ]

    if complete_global_evidence:
        selected_global, sampled = global_units, False
    else:
        selected_global, sampled = _global_evidence_selection(
            global_units,
            maximum_nonspace_chars=global_max_nonspace_chars,
            maximum_units=global_max_units,
        )
    result["global_evidence_window"] = selected_global
    result["global_evidence_window_meta"] = {
        "unit_count": len(selected_global),
        "available_unit_count": len(global_units),
        "sampled": sampled,
    }
    return result


def _deterministic_evidence_expansion_plan(
    plan: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    complete_segments: list[dict[str, Any]],
    topic_max_nonspace_chars: int = COMPACT_EVIDENCE_UNIT_MAX_NONSPACE_CHARS,
    global_max_nonspace_chars: int = COMPACT_GLOBAL_EVIDENCE_MAX_NONSPACE_CHARS,
    global_max_units: int = COMPACT_GLOBAL_EVIDENCE_MAX_UNITS,
    explicit_support_ranges: bool = False,
    complete_global_evidence: bool = False,
) -> dict[str, Any]:
    """Build v44 units with short deterministic IDs over the v43 boundaries.

    Reusing the proven complete-text packing keeps this candidate focused on
    the model-facing reference interface instead of changing editorial spans.
    The internal v43 hashes are replaced only after all units have been
    selected, so the persistent source mapping remains identical.
    """

    result = _compact_evidence_expansion_plan(
        plan,
        source_anchors,
        complete_segments=complete_segments,
        topic_max_nonspace_chars=topic_max_nonspace_chars,
        global_max_nonspace_chars=global_max_nonspace_chars,
        global_max_units=global_max_units,
        explicit_support_ranges=explicit_support_ranges,
        complete_global_evidence=complete_global_evidence,
    )

    token_map: dict[str, str] = {}
    for chapter_index, chapter in enumerate(result["outline"]):
        for topic_index, topic in enumerate(chapter["topics"]):
            for unit_index, row in enumerate(topic["source_window"]):
                old_token = row["source_index"]
                new_token = _v44_token("topic", chapter_index, topic_index, unit_index)
                if new_token in token_map.values():
                    raise ValueError("Deterministic topic evidence tokens must be unique")
                token_map[old_token] = new_token
                row["source_index"] = new_token
            topic["allowed_source_indices"] = [
                row["source_index"] for row in topic["source_window"]
            ]

    for unit_index, row in enumerate(result["global_evidence_window"]):
        old_token = row["source_index"]
        new_token = _v44_token("global", 0, 0, unit_index)
        if new_token in token_map.values():
            raise ValueError("Deterministic global evidence tokens must be unique")
        token_map[old_token] = new_token
        row["source_index"] = new_token

    if len(token_map) != len(
        {
            row["source_index"]
            for chapter in result["outline"]
            for topic in chapter["topics"]
            for row in topic["source_window"]
        }
        | {row["source_index"] for row in result["global_evidence_window"]}
    ):
        raise ValueError("Deterministic evidence token remapping is incomplete")
    return result


def complete_source_text(
    anchors: list[dict[str, Any]], segments: list[dict[str, Any]]
) -> dict[str, str]:
    """Keep exact source text, without upgrading a boundary excerpt into evidence."""

    texts: dict[str, str] = {}
    by_id: dict[str, dict[str, Any]] = {}
    for segment in segments:
        raw_id = segment.get("id", segment.get("segment_id"))
        if raw_id is None:
            raise ValueError("Complete source segment requires a stable ID")
        segment_id = str(raw_id).strip()
        if not segment_id or segment_id in by_id:
            raise ValueError("Complete source segment IDs must be unique and nonempty")
        by_id[segment_id] = segment
    for segment_id, anchor in source_fragment_index(anchors).items():
        source = by_id.get(segment_id)
        if source is None or source.get("start_seconds") != anchor["start_seconds"]:
            raise ValueError("Complete source segment identity or timestamp changed")
        text = source.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("Complete source text cannot be empty")
        excerpt = str(anchor.get("source_text") or anchor["text"])
        if not "".join(text.split()).startswith("".join(excerpt.split())):
            raise ValueError("Complete source text does not match its frozen excerpt")
        texts[segment_id] = text
    return texts


def check_expansion_prompt_size(system: str, user: str, *, maximum: int = 300_000) -> None:
    """Reject oversized complete requests; never truncate source evidence."""

    if type(maximum) is not int or maximum <= 0:
        raise ValueError("Prompt size budget must be a positive integer")
    if len(system) + len(user) > maximum:
        raise ValueError("Complete expansion prompt exceeds its character budget; no request sent")


def _topic_source_token(chapter_index: int, topic_index: int, source_index: int) -> str:
    return f"c{chapter_index:02d}t{topic_index:02d}s{source_index:03d}"


def _bounded_source_text(fragment: Mapping[str, Any]) -> str:
    for key in ("source_text", "text"):
        value = fragment.get(key)
        if isinstance(value, str) and value.strip():
            return "".join(value.split())[:128]
    raise ValueError("Indexed topic window contains an empty source fragment")


def bounded_prompt_source_text(value: Any, *, maximum: int = 160) -> str:
    """Keep an exact, whitespace-preserving prefix for the model-visible payload."""

    if type(maximum) is not int or maximum <= 0:
        raise ValueError("Prompt source preview bound must be a positive integer")
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Prompt source preview cannot be empty")
    nonspace = 0
    end = 0
    for index, char in enumerate(value):
        end = index + 1
        if not char.isspace():
            nonspace += 1
            if nonspace >= maximum:
                break
    return value[:end].strip()


def _resolve_indexed_facts(
    output: Mapping[str, Any],
    plan: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    global_window_indices: bool = False,
    namespaced_source_tokens: bool = False,
    source_token_plan: Mapping[str, Any] | None = None,
    grouped_source_tokens: bool = False,
) -> dict[str, Any]:
    """Translate local fact indices to IDs before the common strict assembler."""

    resolved = deepcopy(dict(output))
    actual_chapters = chapter_nodes(resolved["mindmap"])
    expected_outline = plan["outline"]
    if len(actual_chapters) != len(expected_outline):
        raise ValueError("Indexed expansion changed the chapter count")
    windows = _indexed_topic_windows(plan, source_anchors, candidate_only=global_window_indices)
    catalog_ids = _indexed_candidate_ids(source_anchors)
    catalog_index_by_id = {segment_id: index for index, segment_id in enumerate(catalog_ids)}
    for chapter_index, ((_group, chapter), expected) in enumerate(
        zip(actual_chapters, expected_outline, strict=True)
    ):
        if "chapter_index" not in chapter:
            chapter["chapter_index"] = chapter_index
        actual_topics = chapter.get("children")
        if not isinstance(actual_topics, list) or len(actual_topics) != len(expected["topics"]):
            raise ValueError("Indexed expansion changed a topic count")
        for topic_index, (actual_topic, _expected_topic) in enumerate(
            zip(actual_topics, expected["topics"], strict=True)
        ):
            if isinstance(actual_topic, dict) and "topic_index" not in actual_topic:
                actual_topic["topic_index"] = topic_index
            if not isinstance(actual_topic, dict) or not isinstance(
                actual_topic.get("children"), list
            ):
                raise ValueError("Indexed expansion topics must contain fact leaves")
            for fact_index, fact in enumerate(actual_topic["children"]):
                if not isinstance(fact, dict):
                    raise ValueError("Indexed expansion facts must be objects")
                if any(
                    key in fact
                    for key in (
                        "source_segment_id",
                        "source_segment_ids",
                        "source_segment_range",
                    )
                ):
                    raise ValueError(
                        "Indexed expansion facts cannot contain persistent source fields"
                    )
                values = fact.get("source_indices")
                if (
                    not isinstance(values, list)
                    or not 1 <= len(values) <= 12
                    or any(
                        not isinstance(value, str)
                        if namespaced_source_tokens
                        else type(value) is not int
                        for value in values
                    )
                    or len(set(values)) != len(values)
                ):
                    raise ValueError(
                        f"fact {chapter_index}/{topic_index}/{fact_index} must contain "
                        "unique local source indices"
                    )
                window_ids = windows[(chapter_index, topic_index)]
                token_rows = (
                    source_token_plan["outline"][chapter_index]["topics"][topic_index][
                        "source_window"
                    ]
                    if source_token_plan is not None
                    else []
                )
                token_row_by_index = {
                    row["source_index"]: row for row in token_rows
                }
                allowed_indices = (
                    set(token_row_by_index)
                    if grouped_source_tokens
                    else (
                        {
                            _topic_source_token(chapter_index, topic_index, local_index)
                            for local_index, _segment_id in enumerate(window_ids)
                        }
                        if namespaced_source_tokens
                        else (
                            {catalog_index_by_id[segment_id] for segment_id in window_ids}
                            if global_window_indices
                            else set(range(len(window_ids)))
                        )
                    )
                )
                if any(value not in allowed_indices for value in values):
                    raise ValueError("Fact cites a source outside its local topic window")
                mapped_ids: list[str] = []
                for value in values:
                    if grouped_source_tokens:
                        segment_ids = token_row_by_index[value].get("_source_segment_ids")
                        if (
                            not isinstance(segment_ids, list)
                            or not segment_ids
                            or any(not isinstance(segment_id, str) for segment_id in segment_ids)
                        ):
                            raise ValueError("Grouped source token has no source segment IDs")
                        mapped_ids.extend(segment_ids)
                    elif namespaced_source_tokens:
                        mapped_ids.append(window_ids[int(str(value).rsplit("s", 1)[1])])
                    elif global_window_indices:
                        mapped_ids.append(catalog_ids[value])
                    else:
                        mapped_ids.append(window_ids[value])
                if grouped_source_tokens and len(mapped_ids) > 12:
                    fact["source_segment_ids"] = [mapped_ids[0]]
                    fact["source_segment_range"] = {
                        "start_segment_id": mapped_ids[0],
                        "end_segment_id": mapped_ids[-1],
                    }
                else:
                    fact["source_segment_ids"] = mapped_ids
                fact.pop("source_indices", None)
    return resolved
