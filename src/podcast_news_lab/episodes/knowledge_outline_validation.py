"""Pure chapter-plan/source-boundary validation, without provider orchestration."""

from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import (
    _normalize_source_segment_id,
    indexed_source_catalog,
    resolve_indexed_source_index,
    source_boundary_evidence,
    source_fragment_index,
    validate_boundary_evidence,
    validate_compact_source_segment_refs,
    validate_source_segment_ids,
)
from podcast_news_lab.episodes.knowledge_plan_quality import (
    validate_editorial_plan_metadata,
    validate_editorial_plan_metadata_v16,
)


def validate_plan(output: Mapping[str, Any], anchors: list[dict[str, Any]]) -> dict[str, Any]:
    chapters = output.get("chapters")
    if not isinstance(chapters, list) or not 1 <= len(chapters) <= 60:
        raise ValueError("Plan needs a bounded, nonempty chapter list")
    result = []
    titles = set()
    previous = -1.0
    for chapter in chapters:
        if not isinstance(chapter, dict):
            raise ValueError("Plan chapter must be an object")
        title, index, topics = (chapter.get(key) for key in ("title", "anchor_index", "topics"))
        if not isinstance(title, str) or not title.strip() or title in titles:
            raise ValueError("Plan titles must be unique nonempty text")
        if (
            not isinstance(topics, list)
            or not 1 <= len(topics) <= 20
            or not all(isinstance(topic, str) and topic.strip() for topic in topics)
            or len(set(topics)) != len(topics)
        ):
            raise ValueError("Plan topics must be unique nonempty text")
        if index is not None and (type(index) is not int or not 0 <= index < len(anchors)):
            raise ValueError("Plan anchor index does not exist")
        timestamp = anchors[index]["start_seconds"] if index is not None else None
        if timestamp is not None:
            if timestamp < previous:
                raise ValueError("Plan chapters must follow source chronology")
            previous = timestamp
        titles.add(title)
        result.append({"title": title, "start_seconds": timestamp, "topics": topics})
    return {"chapters": result}


def validate_content_outline(
    output: Mapping[str, Any], anchors: list[dict[str, Any]]
) -> dict[str, Any]:
    """Validate the visible outline that will become the shared source of truth."""
    outline = output.get("outline")
    if not isinstance(outline, list) or not 1 <= len(outline) <= 60:
        raise ValueError("Content outline needs a bounded, nonempty outline")
    result = []
    titles = set()
    previous = -1.0
    active_group: str | None = None
    for chapter in outline:
        if not isinstance(chapter, dict):
            raise ValueError("Content outline chapter must be an object")
        title = chapter.get("title")
        preview = chapter.get("preview")
        index = chapter.get("anchor_index")
        group = chapter.get("group")
        topics = chapter.get("topics")
        if not isinstance(title, str) or not title.strip() or title in titles:
            raise ValueError("Content outline titles must be unique nonempty text")
        if not isinstance(preview, str) or not preview.strip():
            raise ValueError("Content outline previews must be nonempty text")
        if group is not None and (not isinstance(group, str) or not group.strip()):
            raise ValueError("Content outline groups must be nonempty text")
        if group is not None and active_group not in (None, group):
            raise ValueError("Content outline groups must stay contiguous")
        if group is not None:
            active_group = group
        if (
            not isinstance(topics, list)
            or not 1 <= len(topics) <= 20
            or len({topic.get("title") for topic in topics if isinstance(topic, dict)})
            != len(topics)
        ):
            raise ValueError("Content outline topics must be unique and bounded")
        normalized_topics = []
        for topic in topics:
            if not isinstance(topic, dict):
                raise ValueError("Content outline topics must be objects")
            topic_title = topic.get("title")
            focus = topic.get("focus")
            if not isinstance(topic_title, str) or not topic_title.strip():
                raise ValueError("Content outline topic titles must be nonempty text")
            if not isinstance(focus, str) or not focus.strip():
                raise ValueError("Content outline topic focus must be nonempty text")
            topic_index = topic.get("anchor_index")
            if topic_index is not None and (
                type(topic_index) is not int or not 0 <= topic_index < len(anchors)
            ):
                raise ValueError("Content outline topic anchor index does not exist")
            normalized_topics.append(
                {
                    "title": topic_title,
                    "focus": focus,
                    "start_seconds": (
                        anchors[topic_index]["start_seconds"] if topic_index is not None else None
                    ),
                }
            )
        if index is not None and (type(index) is not int or not 0 <= index < len(anchors)):
            raise ValueError("Content outline anchor index does not exist")
        timestamp = anchors[index]["start_seconds"] if index is not None else None
        if timestamp is not None:
            if timestamp < previous:
                raise ValueError("Content outline chapters must follow source chronology")
            previous = timestamp
        entry = {
            "title": title,
            "start_seconds": timestamp,
            "preview": preview,
            "topics": normalized_topics,
        }
        if group is not None:
            entry["group"] = group
        result.append(entry)
        titles.add(title)
    return {"outline": result}


def validate_source_content_outline(
    output: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    derive_boundary_evidence: bool = False,
    compact_references: bool = False,
    ordered_topic_boundaries: bool = False,
) -> dict[str, Any]:
    """Normalize a visible outline while preserving auditable source boundaries.

    The deterministic mode makes the selected source ID authoritative and fills
    the evidence field from the supplied catalog. This avoids asking a model to
    reproduce ASR spelling while still storing an exact, auditable phrase.
    """

    outline = output.get("outline")
    if not isinstance(outline, list) or not 1 <= len(outline) <= 60:
        raise ValueError("Source content outline needs a bounded, nonempty outline")
    fragments = source_fragment_index(source_anchors)
    if not fragments:
        raise ValueError("Source content outline requires usable transcript fragments")
    source_order = list(fragments)
    source_positions = {segment_id: index for index, segment_id in enumerate(source_order)}
    chapter_source_ids: list[str] = []
    chapter_source_positions: list[int] = []
    for chapter in outline:
        if not isinstance(chapter, dict):
            raise ValueError("Source content outline chapter must be an object")
        raw_segment_id = chapter.get("source_segment_id")
        if isinstance(raw_segment_id, bool) or not isinstance(raw_segment_id, (str, int)):
            raise ValueError("Source content outline source_segment_id must be text")
        segment_id = str(raw_segment_id).strip()
        if not segment_id or segment_id not in source_positions:
            raise ValueError("Source content outline source_segment_id is not supplied")
        chapter_source_ids.append(segment_id)
        chapter_source_positions.append(source_positions[segment_id])
    if any(
        current <= previous
        for previous, current in zip(
            chapter_source_positions, chapter_source_positions[1:], strict=False
        )
    ):
        raise ValueError("Source content outline chapters must follow source transcript order")
    result = []
    titles = set()
    previous = -1.0
    active_group: str | None = None
    for chapter_index, chapter in enumerate(outline):
        if not isinstance(chapter, dict):
            raise ValueError("Source content outline chapter must be an object")
        title = chapter.get("title")
        segment_id = chapter_source_ids[chapter_index]
        boundary_evidence = chapter.get("boundary_evidence")
        preview = chapter.get("preview")
        group = chapter.get("group")
        topics = chapter.get("topics")
        if not isinstance(title, str) or not title.strip() or title in titles:
            raise ValueError("Source content outline titles must be unique nonempty text")
        normalized_segment_id = segment_id
        fragment = fragments.get(normalized_segment_id)
        if fragment is None:
            raise ValueError("Source content outline source_segment_id is not supplied")
        if not isinstance(preview, str) or not preview.strip():
            raise ValueError("Source content outline previews must be nonempty text")
        normalized_evidence = (
            source_boundary_evidence(fragment)
            if derive_boundary_evidence
            else validate_boundary_evidence(
                boundary_evidence, normalized_segment_id, source_anchors
            )
        )
        if group is not None and (not isinstance(group, str) or not group.strip()):
            raise ValueError("Source content outline groups must be nonempty text")
        if group is not None and active_group not in (None, group):
            raise ValueError("Source content outline groups must stay contiguous")
        if group is not None:
            active_group = group
        if (
            not isinstance(topics, list)
            or not 1 <= len(topics) <= 20
            or any(not isinstance(topic, dict) for topic in topics)
            or len({topic.get("title") for topic in topics}) != len(topics)
        ):
            raise ValueError("Source content outline topics must be unique and bounded")
        chapter_start = chapter_source_positions[chapter_index]
        chapter_end = (
            chapter_source_positions[chapter_index + 1]
            if chapter_index + 1 < len(chapter_source_positions)
            else len(source_order)
        )
        ordered_topic_ids: list[str] = []
        ordered_topic_positions: list[int] = []
        if ordered_topic_boundaries:
            for topic_index, topic in enumerate(topics):
                if not isinstance(topic, dict):
                    raise ValueError("Source content outline topics must be objects")
                if "source_segment_ids" in topic or "source_segment_range" in topic:
                    raise ValueError(
                        "Ordered source topics must use exactly one source_segment_id"
                    )
                topic_id = _normalize_source_segment_id(
                    topic.get("source_segment_id"),
                    field=(
                        "Source content outline topic "
                        f"{topic_index} source_segment_id"
                    ),
                )
                topic_position = source_positions.get(topic_id)
                if topic_position is None:
                    raise ValueError(
                        "Source content outline topic source_segment_id is not supplied"
                    )
                if not chapter_start <= topic_position < chapter_end:
                    raise ValueError(
                        "Source content outline topic source_segment_id crosses a chapter boundary"
                    )
                if ordered_topic_positions and topic_position <= ordered_topic_positions[-1]:
                    raise ValueError(
                        "Source content outline topics must follow source transcript order"
                    )
                ordered_topic_ids.append(topic_id)
                ordered_topic_positions.append(topic_position)
        normalized_topics = []
        for topic_index, topic in enumerate(topics):
            topic_title = topic.get("title")
            focus = topic.get("focus")
            if not isinstance(topic_title, str) or not topic_title.strip():
                raise ValueError("Source content outline topic titles must be nonempty text")
            if not isinstance(focus, str) or not focus.strip():
                raise ValueError("Source content outline topic focus must be nonempty text")
            if compact_references:
                if ordered_topic_boundaries:
                    topic_end_position = (
                        ordered_topic_positions[topic_index + 1] - 1
                        if topic_index + 1 < len(ordered_topic_positions)
                        else chapter_end - 1
                    )
                    topic_start_id = ordered_topic_ids[topic_index]
                    topic_end_id = source_order[topic_end_position]
                    topic_ids, topic_range, expanded_topic_ids = (
                        validate_compact_source_segment_refs(
                            [topic_start_id],
                            {
                                "start_segment_id": topic_start_id,
                                "end_segment_id": topic_end_id,
                            },
                            source_anchors,
                            field="source content outline topic source_segment_ids",
                        )
                    )
                else:
                    has_plural_ids = "source_segment_ids" in topic
                    has_singular_id = "source_segment_id" in topic
                    if has_plural_ids and has_singular_id:
                        raise ValueError(
                            "Source content outline topic cannot contain both singular "
                            "and plural IDs"
                        )
                    topic_ids, topic_range, expanded_topic_ids = (
                        validate_compact_source_segment_refs(
                            topic.get("source_segment_ids") if has_plural_ids else None,
                            topic.get("source_segment_range"),
                            source_anchors,
                            field="source content outline topic source_segment_ids",
                            singular_value=topic.get("source_segment_id")
                            if has_singular_id
                            else None,
                        )
                    )
                if any(
                    source_positions[segment_id] < chapter_start
                    or source_positions[segment_id] >= chapter_end
                    for segment_id in expanded_topic_ids
                ):
                    raise ValueError(
                        "Source content outline topic source references cross a chapter boundary"
                    )
                normalized_topic = {
                    "title": topic_title,
                    "focus": focus,
                    "source_segment_ids": topic_ids,
                    "topic_index": topic_index,
                }
                if topic_range is not None:
                    normalized_topic["source_segment_range"] = topic_range
            else:
                topic_ids = validate_source_segment_ids(
                    topic.get("source_segment_ids"),
                    source_anchors,
                    field="source content outline topic source_segment_ids",
                )
                normalized_topic = {
                    "title": topic_title,
                    "focus": focus,
                    "source_segment_ids": topic_ids,
                }
            normalized_topics.append(normalized_topic)
        timestamp = float(fragment["start_seconds"])
        if timestamp < previous:
            raise ValueError("Source content outline chapters must follow source chronology")
        previous = timestamp
        entry = {
            "title": title,
            "start_seconds": timestamp,
            "preview": preview,
            "source_segment_id": normalized_segment_id,
            "boundary_evidence": normalized_evidence,
            "topics": normalized_topics,
        }
        if compact_references:
            entry["chapter_index"] = chapter_index
        if group is not None:
            entry["group"] = group
        result.append(entry)
        titles.add(title)
    return {"outline": result}


def validate_indexed_source_content_outline(
    output: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    explicit_topic_support_ranges: bool = False,
) -> dict[str, Any]:
    """Resolve model-visible positions before applying source checks.

    The regular indexed protocol derives a topic window from the next topic's
    structural boundary. The support-range candidate keeps that boundary
    separate: a planner may explicitly extend a topic's evidence to a later
    source candidate in the same chapter.
    """

    catalog = indexed_source_catalog(source_anchors)
    raw_outline = output.get("outline")
    if not isinstance(raw_outline, list):
        raise ValueError("Indexed source content outline must contain an outline array")
    resolved = deepcopy(dict(output))
    outline = deepcopy(raw_outline)
    fragments = source_fragment_index(source_anchors)
    source_order = list(fragments)
    source_positions = {segment_id: index for index, segment_id in enumerate(source_order)}
    topic_boundaries: dict[tuple[int, int], str] = {}
    for chapter_index, chapter in enumerate(outline):
        if not isinstance(chapter, dict):
            raise ValueError("Indexed source content outline chapters must be objects")
        forbidden = {
            key
            for key in chapter
            if key in {"anchor_index", "source_segment_id", "boundary_evidence"}
        }
        if forbidden:
            raise ValueError("Indexed source chapters cannot contain persistent source fields")
        chapter["source_segment_id"] = resolve_indexed_source_index(
            chapter.get("source_index"), source_anchors, catalog, field=f"chapter {chapter_index}"
        )
        topics = chapter.get("topics")
        if not isinstance(topics, list):
            raise ValueError("Indexed source chapters must contain topics")
        chapter_start = source_positions[chapter["source_segment_id"]]
        chapter_end = (
            source_positions[
                resolve_indexed_source_index(
                    outline[chapter_index + 1].get("source_index"),
                    source_anchors,
                    catalog,
                    field=f"chapter {chapter_index + 1}",
                )
            ]
            if chapter_index + 1 < len(outline)
            else len(source_order)
        )
        previous_topic_position = -1
        for topic_index, topic in enumerate(topics):
            if not isinstance(topic, dict):
                raise ValueError("Indexed source topics must be objects")
            if any(
                key in topic
                for key in (
                    "anchor_index",
                    "source_segment_id",
                    "source_segment_ids",
                    "source_segment_range",
                )
            ):
                raise ValueError("Indexed source topics cannot contain persistent source fields")
            topic_segment_id = resolve_indexed_source_index(
                topic.get("source_index"),
                source_anchors,
                catalog,
                field=f"chapter {chapter_index} topic {topic_index}",
            )
            topic_position = source_positions[topic_segment_id]
            if not chapter_start <= topic_position < chapter_end:
                raise ValueError(
                    "Indexed source topic boundary crosses a chapter boundary"
                )
            if topic_position <= previous_topic_position:
                raise ValueError("Indexed source topics must follow source transcript order")
            previous_topic_position = topic_position
            topic_boundaries[(chapter_index, topic_index)] = topic_segment_id
            if explicit_topic_support_ranges:
                support = topic.get("support_source_range")
                if not isinstance(support, Mapping):
                    raise ValueError(
                        "Indexed source topics require an explicit support_source_range"
                    )
                start_index = support.get("start_source_index")
                end_index = support.get("end_source_index")
                if type(start_index) is not int or type(end_index) is not int:
                    raise ValueError(
                        "Indexed source support ranges require integer source indices"
                    )
                if start_index != topic.get("source_index"):
                    raise ValueError(
                        "Indexed source support range must start at its topic boundary"
                    )
                support_start_id = resolve_indexed_source_index(
                    start_index,
                    source_anchors,
                    catalog,
                    field=(
                        f"chapter {chapter_index} topic {topic_index} "
                        "support_source_range.start_source_index"
                    ),
                )
                support_end_id = resolve_indexed_source_index(
                    end_index,
                    source_anchors,
                    catalog,
                    field=(
                        f"chapter {chapter_index} topic {topic_index} "
                        "support_source_range.end_source_index"
                    ),
                )
                support_start = source_positions[support_start_id]
                support_end = source_positions[support_end_id]
                if support_start != topic_position or support_start > support_end:
                    raise ValueError(
                        "Indexed source support range must start at the topic boundary"
                    )
                if support_end >= chapter_end:
                    raise ValueError(
                        "Indexed source support range crosses a chapter boundary"
                    )
                # Keep only the range representative in the compact persisted
                # shape; the inclusive range carries the full support span.
                topic["source_segment_ids"] = [support_start_id]
                topic["source_segment_range"] = {
                    "start_segment_id": support_start_id,
                    "end_segment_id": support_end_id,
                }
            else:
                topic["source_segment_id"] = topic_segment_id
    resolved["outline"] = outline
    normalized = validate_source_content_outline(
        resolved,
        source_anchors,
        derive_boundary_evidence=True,
        compact_references=True,
        ordered_topic_boundaries=not explicit_topic_support_ranges,
    )
    if explicit_topic_support_ranges:
        for chapter_index, chapter in enumerate(normalized["outline"]):
            for topic_index, topic in enumerate(chapter["topics"]):
                topic["topic_boundary_segment_id"] = topic_boundaries[
                    (chapter_index, topic_index)
                ]
                topic["support_source_segment_range"] = deepcopy(
                    topic["source_segment_range"]
                )
    return normalized


def validate_editorial_indexed_source_content_outline(
    output: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    *,
    strict_v16: bool = False,
    explicit_topic_support_ranges: bool = False,
) -> dict[str, Any]:
    """Resolve editorial source positions while retaining the internal ledger."""

    metadata = (
        validate_editorial_plan_metadata_v16(output)
        if strict_v16
        else validate_editorial_plan_metadata(output)
    )
    normalized = validate_indexed_source_content_outline(
        output,
        source_anchors,
        explicit_topic_support_ranges=explicit_topic_support_ranges,
    )
    for chapter, chapter_metadata in zip(
        normalized["outline"], metadata, strict=True
    ):
        chapter.update(chapter_metadata)
    return normalized


def validate_editorial_indexed_source_content_outline_v16(
    output: Mapping[str, Any], source_anchors: list[dict[str, Any]]
) -> dict[str, Any]:
    """Apply the v16 role and concrete-title contract to indexed source plans."""

    return validate_editorial_indexed_source_content_outline(
        output, source_anchors, strict_v16=True
    )


def validate_editorial_indexed_source_content_outline_v17(
    output: Mapping[str, Any], source_anchors: list[dict[str, Any]]
) -> dict[str, Any]:
    """Apply v17's explicit same-chapter topic support-range contract."""

    return validate_editorial_indexed_source_content_outline(
        output,
        source_anchors,
        strict_v16=True,
        explicit_topic_support_ranges=True,
    )
