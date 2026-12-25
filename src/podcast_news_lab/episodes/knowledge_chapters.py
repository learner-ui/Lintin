"""Shared chapter contract and non-destructive projection of legacy knowledge."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from copy import deepcopy
from math import isfinite
from typing import Any

DEFAULT_TRANSCRIPT_ANCHOR_LIMIT = 200
_SOURCE_ANCHOR_EXCERPT_CHARS = 64
COMPACT_SOURCE_SEGMENT_ID_LIMIT = 12
# A 175-minute episode in the local corpus can contain more than 1,000 timed
# fragments. Keep the serialized representation compact while allowing the
# server to audit a complete bounded topic span.
COMPACT_SOURCE_SEGMENT_RANGE_MAX = 4096
INDEXED_SOURCE_CATALOG_MAX = 4096
_BOUNDARY_FILLER_PHRASES = frozenset(
    {
        "嗯",
        "呃",
        "啊",
        "哦",
        "好",
        "好的",
        "对",
        "对的",
        "谢谢",
        "谢谢大家",
        "感谢收听",
        "欢迎收听",
        "欢迎大家收听",
        "我们下期再见",
        "下期再见",
        "拜拜",
        "再见",
        "um",
        "uh",
        "嗯嗯",
    }
)


def _children(node: Mapping[str, Any]) -> list[Any]:
    children = node.get("children", [])
    if not isinstance(children, list):
        raise ValueError("Mindmap children must be arrays")
    return children


def _validate_facts(node: Mapping[str, Any]) -> None:
    for child in _children(node):
        if isinstance(child, str) and child.strip():
            continue
        if (
            not isinstance(child, dict)
            or not isinstance(child.get("name"), str)
            or not child["name"].strip()
        ):
            raise ValueError("Mindmap facts must be nonempty text or named objects")
        if child.get("kind") is not None:
            raise ValueError("Part/chapter markers cannot occur inside chapter facts")
        _validate_facts(child)


def _validate_three_level_chapter(node: Mapping[str, Any]) -> None:
    """Require a chapter to contain named topics and atomic fact leaves."""

    topics = _children(node)
    if not topics:
        raise ValueError("Three-level chapters must contain topics")
    for topic in topics:
        if (
            not isinstance(topic, Mapping)
            or not isinstance(topic.get("name"), str)
            or not topic["name"].strip()
            or topic.get("kind") is not None
        ):
            raise ValueError("Three-level chapters must contain named topic objects")
        facts = _children(topic)
        if not facts:
            raise ValueError("Three-level topics must contain facts")
        for fact in facts:
            if isinstance(fact, str) and fact.strip():
                continue
            if (
                isinstance(fact, Mapping)
                and isinstance(fact.get("name"), str)
                and fact["name"].strip()
                and fact.get("kind") is None
                and "children" not in fact
            ):
                continue
            raise ValueError("Three-level facts must be leaf text or named leaf objects")


def chapter_nodes(mindmap: Mapping[str, Any]) -> list[tuple[str | None, dict[str, Any]]]:
    """A Part is a container; its children, not the Part itself, are chapters."""
    chapters: list[tuple[str | None, dict[str, Any]]] = []
    if not isinstance(mindmap, Mapping):
        raise ValueError("Mindmap must be an object")
    for node in _children(mindmap):
        if (
            not isinstance(node, dict)
            or not isinstance(node.get("name"), str)
            or not node["name"].strip()
        ):
            raise ValueError("Mindmap chapters must be named objects")
        if node.get("kind") == "group":
            if not _children(node):
                raise ValueError("Mindmap groups must contain chapters")
            for chapter in _children(node):
                if not isinstance(chapter, dict) or not isinstance(chapter.get("name"), str):
                    raise ValueError("Mindmap groups must contain named chapters")
                chapters.append((node["name"], chapter))
        else:
            chapters.append((None, node))
    return chapters


def _time(value: Any) -> float | None:
    return (
        value
        if isinstance(value, (int, float))
        and not isinstance(value, bool)
        and isfinite(value)
        and value >= 0
        else None
    )


def _bounded_excerpt(value: str, max_nonspace_chars: int) -> str:
    """Keep an exact prefix without appending synthetic truncation markers."""

    if max_nonspace_chars <= 0:
        return ""
    nonspace = 0
    end = 0
    for index, char in enumerate(value):
        end = index + 1
        if not char.isspace():
            nonspace += 1
            if nonspace >= max_nonspace_chars:
                break
    return value[:end].strip()


def transcript_anchors(
    segments: Sequence[Mapping[str, Any]],
    transcript: str,
    *,
    max_anchors: int | None = DEFAULT_TRANSCRIPT_ANCHOR_LIMIT,
    include_unmatched: bool = False,
) -> list[dict[str, Any]]:
    """Return timed excerpts, optionally retaining every source segment.

    The default remains a bounded set of uniquely matched corrected-text
    excerpts. Source-evidence experiments can opt into all timed segments;
    unmatched segments use an exact raw-ASR excerpt and retain the same stable
    ID, rather than inventing a fuzzy corrected-text match.
    """
    if max_anchors is not None and (type(max_anchors) is not int or max_anchors <= 0):
        raise ValueError("Transcript anchor limit must be a positive integer or None")
    # ASR often spaces every Chinese token; faithful cleanup removes those spaces.
    # Keep punctuation, digits and words exact: fuzzy matching can change the facts.
    positions = [index for index, char in enumerate(transcript) if not char.isspace()]
    compact = "".join(transcript[index] for index in positions)
    anchors = []
    for segment in segments:
        raw_text = str(segment.get("text") or "").strip()
        key = "".join(raw_text.split())[:32]
        timestamp = _time(segment.get("start_seconds"))
        segment_id = segment.get("id", segment.get("segment_id"))
        if not raw_text or timestamp is None:
            continue
        offset = compact.find(key) if len(key) >= 8 else -1
        uniquely_matched = offset >= 0 and compact.find(key, offset + 1) < 0
        if not uniquely_matched and not include_unmatched:
            continue
        text = (
            transcript[positions[offset] : positions[offset + len(key) - 1] + 1]
            if uniquely_matched
            else _bounded_excerpt(raw_text, _SOURCE_ANCHOR_EXCERPT_CHARS)
        )
        if not text:
            continue
        anchor = {"start_seconds": timestamp, "text": text}
        # Keep the historical anchor shape for fixtures and callers that do
        # not have persistent segment IDs. Source-evidence candidates filter
        # these legacy anchors out before requiring provenance.
        if segment_id is not None and str(segment_id).strip():
            anchor["segment_id"] = str(segment_id).strip()
        if include_unmatched:
            anchor["source_text"] = _bounded_excerpt(raw_text, _SOURCE_ANCHOR_EXCERPT_CHARS)
        end_seconds = _time(segment.get("end_seconds"))
        if end_seconds is not None:
            anchor["end_seconds"] = end_seconds
        speaker = segment.get("speaker")
        if isinstance(speaker, str) and speaker.strip():
            anchor["speaker"] = speaker.strip()
        anchors.append(anchor)
    if max_anchors is None or len(anchors) <= max_anchors:
        return anchors
    # Sample across the whole input, not only its beginning. No synthetic times.
    step = max(1, (len(anchors) + max_anchors - 1) // max_anchors)
    return anchors[::step]


def source_transcript_anchors(
    segments: Sequence[Mapping[str, Any]], transcript: str
) -> list[dict[str, Any]]:
    """Expose every usable timed segment for an explicit provenance run."""

    return transcript_anchors(
        segments,
        transcript,
        max_anchors=None,
        include_unmatched=True,
    )


def source_time_anchors(segments: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Return a compact complete catalog of usable source start times."""

    anchors: list[dict[str, Any]] = []
    for segment in segments:
        timestamp = _time(segment.get("start_seconds"))
        text = _bounded_excerpt(str(segment.get("text") or "").strip(), 64)
        if timestamp is None or not text or not is_boundary_candidate({"text": text}):
            continue
        anchors.append({"start_seconds": timestamp, "text": text})
    return anchors


def _compact_source_text(value: Any) -> str:
    return "".join(str(value or "").split()).strip()


def is_boundary_candidate(fragment: Mapping[str, Any]) -> bool:
    """Return whether a timed fragment can safely anchor a content boundary."""

    text = _compact_source_text(fragment.get("text"))
    if len(text) < 8:
        return False
    return text.casefold() not in _BOUNDARY_FILLER_PHRASES


def indexed_source_catalog(
    anchors: Sequence[Mapping[str, Any]],
    *,
    maximum: int = INDEXED_SOURCE_CATALOG_MAX,
) -> list[dict[str, Any]]:
    """Expose candidate positions without serializing persistent segment IDs.

    The returned index is the only source reference visible to the model. The
    server keeps the supplied anchor order and resolves the index back to the
    stable ID after validation.
    """

    if type(maximum) is not int or maximum <= 0:
        raise ValueError("Indexed source catalog bound must be a positive integer")
    fragments = source_fragment_index(anchors)
    result: list[dict[str, Any]] = []
    for anchor in anchors:
        raw_id = anchor.get("segment_id", anchor.get("id"))
        if raw_id is None:
            continue
        segment_id = str(raw_id).strip()
        fragment = fragments.get(segment_id)
        if fragment is None or not is_boundary_candidate(fragment):
            continue
        if len(result) >= maximum:
            raise ValueError("Indexed source catalog exceeds its bounded size")
        entry: dict[str, Any] = {
            "source_index": len(result),
            "start_seconds": fragment["start_seconds"],
            "text": _bounded_excerpt(
                str(fragment.get("source_text") or fragment.get("text") or ""),
                _SOURCE_ANCHOR_EXCERPT_CHARS,
            ),
        }
        speaker = fragment.get("speaker")
        if isinstance(speaker, str) and speaker.strip():
            entry["speaker"] = speaker.strip()
        result.append(entry)
    if not result:
        raise ValueError("Indexed source catalog requires usable boundary candidates")
    return result


def _boundary_candidate_fragments(
    anchors: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    fragments = source_fragment_index(anchors)
    return [
        fragment
        for anchor in anchors
        if (segment_id := str(anchor.get("segment_id", anchor.get("id")) or "").strip())
        and (fragment := fragments.get(segment_id)) is not None
        and is_boundary_candidate(fragment)
    ]


def _indexed_source_map(
    anchors: Sequence[Mapping[str, Any]],
    catalog: Sequence[Mapping[str, Any]],
) -> dict[int, str]:
    candidates = indexed_source_catalog(anchors)
    if list(catalog) != candidates:
        raise ValueError("Indexed source catalog does not match the supplied transcript")
    fragments = _boundary_candidate_fragments(anchors)
    return {
        index: str(fragment["segment_id"])
        for index, fragment in enumerate(fragments)
    }


def resolve_indexed_source_index(
    value: Any,
    anchors: Sequence[Mapping[str, Any]],
    catalog: Sequence[Mapping[str, Any]],
    *,
    field: str,
) -> str:
    """Resolve one model-visible source index to an existing stable ID."""

    if type(value) is not int or not 0 <= value < len(catalog):
        raise ValueError(f"{field} must be an in-range integer source index")
    mapping = _indexed_source_map(anchors, catalog)
    try:
        return mapping[value]
    except KeyError as exc:
        raise ValueError(f"{field} does not reference a supplied source candidate") from exc


def validate_indexed_source_indices(
    values: Any,
    anchors: Sequence[Mapping[str, Any]],
    catalog: Sequence[Mapping[str, Any]],
    *,
    field: str,
    minimum: int = 1,
    maximum: int = COMPACT_SOURCE_SEGMENT_ID_LIMIT,
) -> list[str]:
    """Validate unique model indices and return their stable source IDs."""

    if (
        not isinstance(values, list)
        or not minimum <= len(values) <= maximum
        or any(type(value) is not int for value in values)
        or len(set(values)) != len(values)
    ):
        raise ValueError(f"{field} must contain {minimum}-{maximum} unique source indices")
    return [
        resolve_indexed_source_index(value, anchors, catalog, field=f"{field}[{index}]")
        for index, value in enumerate(values)
    ]


def source_fragment_index(
    anchors: Sequence[Mapping[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Index usable transcript fragments by their stable source segment ID."""

    fragments: dict[str, dict[str, Any]] = {}
    for anchor in anchors:
        raw_id = anchor.get("segment_id", anchor.get("id"))
        timestamp = _time(anchor.get("start_seconds"))
        text = anchor.get("text")
        if raw_id is None or timestamp is None or not isinstance(text, str) or not text.strip():
            continue
        segment_id = str(raw_id).strip()
        if not segment_id:
            continue
        if segment_id in fragments:
            raise ValueError("Source fragment IDs must be unique")
        fragments[segment_id] = dict(anchor) | {
            "segment_id": segment_id,
            "start_seconds": timestamp,
        }
    return fragments


def _ordered_source_segment_ids(
    anchors: Sequence[Mapping[str, Any]],
) -> list[str]:
    """Return usable source IDs in their supplied transcript order."""

    fragments = source_fragment_index(anchors)
    ordered: list[str] = []
    for anchor in anchors:
        raw_id = anchor.get("segment_id", anchor.get("id"))
        if raw_id is None:
            continue
        segment_id = str(raw_id).strip()
        if segment_id in fragments:
            ordered.append(segment_id)
    return ordered


def _normalize_source_segment_id(value: Any, *, field: str) -> str:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise ValueError(f"{field} must contain a source fragment ID")
    normalized = str(value).strip()
    if not normalized:
        raise ValueError(f"{field} must contain a nonempty source fragment ID")
    return normalized


def validate_source_segment_range(
    value: Any,
    anchors: Sequence[Mapping[str, Any]],
    *,
    field: str,
    maximum_span: int = COMPACT_SOURCE_SEGMENT_RANGE_MAX,
) -> dict[str, str]:
    """Validate one inclusive, ordered span in the supplied source catalog."""

    if not isinstance(value, Mapping):
        raise ValueError(f"{field} must be an object")
    if type(maximum_span) is not int or maximum_span <= 0:
        raise ValueError("Source segment range bound must be a positive integer")
    start = _normalize_source_segment_id(
        value.get("start_segment_id"), field=f"{field}.start_segment_id"
    )
    end = _normalize_source_segment_id(
        value.get("end_segment_id"), field=f"{field}.end_segment_id"
    )
    ordered = _ordered_source_segment_ids(anchors)
    positions = {segment_id: index for index, segment_id in enumerate(ordered)}
    if start not in positions or end not in positions:
        raise ValueError(f"{field} references a source fragment not supplied by the transcript")
    start_index, end_index = positions[start], positions[end]
    if start_index > end_index:
        raise ValueError(f"{field} must follow source transcript order")
    if end_index - start_index + 1 > maximum_span:
        raise ValueError(f"{field} exceeds the bounded source span")
    return {"start_segment_id": start, "end_segment_id": end}


def expand_source_segment_range(
    value: Any,
    anchors: Sequence[Mapping[str, Any]],
    *,
    field: str,
    maximum_span: int = COMPACT_SOURCE_SEGMENT_RANGE_MAX,
) -> list[str]:
    """Expand a validated inclusive range without inventing IDs or timestamps."""

    normalized = validate_source_segment_range(
        value,
        anchors,
        field=field,
        maximum_span=maximum_span,
    )
    ordered = _ordered_source_segment_ids(anchors)
    start = ordered.index(normalized["start_segment_id"])
    end = ordered.index(normalized["end_segment_id"])
    return ordered[start : end + 1]


def validate_compact_source_segment_refs(
    values: Any,
    segment_range: Any,
    anchors: Sequence[Mapping[str, Any]],
    *,
    field: str,
    singular_value: Any = None,
    minimum: int = 1,
    maximum: int = COMPACT_SOURCE_SEGMENT_ID_LIMIT,
    maximum_range_span: int = COMPACT_SOURCE_SEGMENT_RANGE_MAX,
    maximum_expanded: int = COMPACT_SOURCE_SEGMENT_RANGE_MAX,
) -> tuple[list[str], dict[str, str] | None, list[str]]:
    """Validate compact representative IDs plus an optional contiguous span.

    The returned third item is an ordered, in-catalog expansion used only for
    subset checks. It is intentionally not serialized into model output.
    """

    if values is not None and singular_value is not None:
        raise ValueError(f"{field} cannot contain both singular and plural source IDs")
    if values is None and singular_value is not None:
        values = [singular_value]
    if values is None:
        values = []
    ids = validate_source_segment_ids(
        values,
        anchors,
        field=field,
        minimum=0,
        maximum=maximum,
    )
    normalized_range = None
    range_ids: list[str] = []
    if segment_range is not None:
        normalized_range = validate_source_segment_range(
            segment_range,
            anchors,
            field=f"{field}.source_segment_range",
            maximum_span=maximum_range_span,
        )
        range_ids = expand_source_segment_range(
            normalized_range,
            anchors,
            field=f"{field}.source_segment_range",
            maximum_span=maximum_range_span,
        )
        range_set = set(range_ids)
        if any(segment_id not in range_set for segment_id in ids):
            raise ValueError(f"{field} representative IDs must lie inside its source range")
        if not ids:
            ids = [normalized_range["start_segment_id"]]
            if normalized_range["end_segment_id"] != normalized_range["start_segment_id"]:
                ids.append(normalized_range["end_segment_id"])

    expanded_set = set(ids) | set(range_ids)
    if len(expanded_set) < minimum:
        raise ValueError(f"{field} must contain at least one source reference")
    if type(maximum_expanded) is not int or maximum_expanded <= 0:
        raise ValueError("Expanded source reference bound must be a positive integer")
    if len(expanded_set) > maximum_expanded:
        raise ValueError(f"{field} expands beyond the bounded source reference limit")
    ordered = _ordered_source_segment_ids(anchors)
    expanded = [segment_id for segment_id in ordered if segment_id in expanded_set]
    return ids, normalized_range, expanded


def source_boundary_evidence(fragment: Mapping[str, Any]) -> str:
    """Return a short exact catalog excerpt suitable for a chapter boundary."""

    for key in ("source_text", "text"):
        value = fragment.get(key)
        if not isinstance(value, str) or not value.strip():
            continue
        excerpt = _bounded_excerpt(value, _SOURCE_ANCHOR_EXCERPT_CHARS)
        if len("".join(excerpt.split())) >= 8:
            return excerpt
    raise ValueError("Source fragment cannot provide boundary evidence")


def validate_source_segment_ids(
    values: Any,
    anchors: Sequence[Mapping[str, Any]],
    *,
    field: str,
    minimum: int = 1,
    maximum: int = 24,
) -> list[str]:
    """Require bounded provenance references to supplied transcript fragments."""

    if (
        not isinstance(values, list)
        or not minimum <= len(values) <= maximum
        or any(isinstance(value, bool) or not isinstance(value, (str, int)) for value in values)
    ):
        raise ValueError(f"{field} must contain {minimum}-{maximum} source fragment IDs")
    normalized = [str(value).strip() for value in values]
    if any(not value for value in normalized) or len(set(normalized)) != len(normalized):
        raise ValueError(f"{field} must contain unique nonempty source fragment IDs")
    fragments = source_fragment_index(anchors)
    if any(value not in fragments for value in normalized):
        raise ValueError(f"{field} contains a source fragment not supplied by the transcript")
    return normalized


def validate_boundary_evidence(
    evidence: Any,
    segment_id: str,
    anchors: Sequence[Mapping[str, Any]],
) -> str:
    """Require a short contiguous phrase from the selected source fragment."""

    if not isinstance(evidence, str) or len("".join(evidence.split())) < 8:
        raise ValueError("boundary_evidence must be a nonempty source phrase")
    fragments = source_fragment_index(anchors)
    fragment = fragments.get(segment_id)
    if fragment is None:
        raise ValueError("boundary_evidence references an unknown source fragment")
    compact_evidence = "".join(evidence.split())
    compact_fragments = [
        "".join(str(fragment[key]).split())
        for key in ("text", "source_text")
        if isinstance(fragment.get(key), str)
    ]
    if not any(compact_evidence in candidate for candidate in compact_fragments):
        raise ValueError("boundary_evidence is not a contiguous phrase in its source fragment")
    return evidence.strip()


def validate_chapter_identity(
    output: Mapping[str, Any],
    *,
    allowed_times: set[float] | None = None,
    require_three_level: bool = False,
) -> dict[str, Any]:
    """Fail before publication when a model creates an invalid chapter plan."""
    chapters = chapter_nodes(output["mindmap"])
    outline = output["outline"]
    if not isinstance(outline, list):
        raise ValueError("Outline must be an array")
    roots = _children(output["mindmap"])
    grouped = [node for node in roots if node.get("kind") == "group"]
    if grouped and len(grouped) != len(roots):
        raise ValueError("Grouped and ungrouped chapters cannot be mixed")
    if len(outline) != len(chapters):
        raise ValueError("Outline and mindmap chapter counts differ")
    previous = -1.0
    for item, (group, node) in zip(outline, chapters, strict=True):
        if not isinstance(item, dict) or not node["name"].strip():
            raise ValueError("Chapter titles must be nonempty text")
        if item.get("title") != node["name"] or item.get("group") != group:
            raise ValueError("Outline and mindmap chapter titles/groups differ")
        if not isinstance(item.get("preview"), str):
            raise ValueError("Chapter preview must be text")
        timestamp = node.get("timestamp")
        if item.get("start_seconds") is not None and _time(item["start_seconds"]) is None:
            raise ValueError("Outline timestamps must be finite nonnegative numbers")
        if timestamp != item.get("start_seconds"):
            raise ValueError("Outline and mindmap chapter timestamps differ")
        if timestamp is not None:
            valid = _time(timestamp)
            if valid is None or valid < previous:
                raise ValueError("Chapter timestamps must be finite, nonnegative and ordered")
            if allowed_times is not None and valid not in allowed_times:
                raise ValueError("Chapter timestamp has no supplied source anchor")
            previous = valid
        if node.get("kind") not in (None, "chapter"):
            raise ValueError("Nested Part groups or unknown chapter kinds are not supported")
        if require_three_level:
            _validate_three_level_chapter(node)
        else:
            _validate_facts(node)
    for group in grouped:
        timestamp = group.get("timestamp")
        if timestamp is not None and _time(timestamp) is None:
            raise ValueError("Part timestamps must be finite nonnegative numbers")
        if timestamp != group["children"][0].get("timestamp"):
            raise ValueError("Part timestamp must equal its first chapter")
    return dict(output)


def project_knowledge_chapters(output: Mapping[str, Any]) -> dict[str, Any]:
    """Use the authored tree for both views, without changing saved AI runs.

    Legacy previews are reusable only by unambiguous identity, never by index
    or fuzzy topic similarity. Unmatched previews show existing child labels;
    this is a display projection, not a new AI summary or semantic regrouping.
    """
    projected = deepcopy(dict(output))
    tree = projected.get("mindmap")
    original = projected.get("outline") or []
    if not isinstance(tree, dict) or not tree.get("children"):
        return projected
    try:
        chapters = chapter_nodes(tree)
    except ValueError:
        # Historical incomplete artifacts stay readable; new runs are validated.
        return projected
    entries = []
    for group, node in chapters:
        timestamp = _time(node.get("timestamp"))
        matches = [
            item
            for item in original
            if isinstance(item, dict)
            and item.get("title") == node["name"]
            and item.get("group") == group
        ]
        if not matches and timestamp is not None:
            matches = [
                item
                for item in original
                if isinstance(item, dict)
                and _time(item.get("start_seconds")) == timestamp
                and item.get("group") == group
            ]
        match = matches[0] if len(matches) == 1 else {}
        if timestamp is None:
            timestamp = _time(match.get("start_seconds", match.get("timestamp")))
        node["timestamp"] = timestamp
        preview = match.get("preview")
        if not isinstance(preview, str):
            preview = "; ".join(
                child if isinstance(child, str) else str(child.get("name") or "")
                for child in node.get("children") or []
                if isinstance(child, (str, dict))
            )
        entry = {
            "title": node["name"],
            "start_seconds": timestamp,
            "preview": preview,
            "source_outline_index": match.get("source_outline_index", original.index(match))
            if match
            else None,
        }
        if group is not None:
            entry["group"] = group
        entries.append(entry)
    for node in tree["children"]:
        if node.get("kind") == "group":
            node["timestamp"] = (
                _time(node["children"][0].get("timestamp")) if node.get("children") else None
            )
    projected["outline"] = entries
    return projected
