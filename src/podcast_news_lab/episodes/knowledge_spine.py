"""Shared editorial spine contracts for episode knowledge generation.

The spine is deliberately small: one model call decides the visible chapter
and topic structure, and a second call writes the seven public derivatives
against that locked structure.  This module owns only deterministic shaping
and validation; provider calls remain in the application service.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from copy import deepcopy
from math import isfinite
from typing import Any

from podcast_news_lab.knowledge_pipeline import KNOWLEDGE_OUTPUT_FIELDS


def build_spine_source_catalog(
    segments: Sequence[Mapping[str, Any]],
    *,
    excerpt_characters: int = 120,
) -> list[dict[str, Any]]:
    """Expose stable positional source anchors without leaking persistent IDs."""

    if type(excerpt_characters) is not int or excerpt_characters < 16:
        raise ValueError("Spine source catalog excerpt bound is invalid")
    catalog: list[dict[str, Any]] = []
    for index, segment in enumerate(segments):
        text = str(segment.get("text") or "").strip()
        if not text:
            continue
        start_seconds = segment.get("start_seconds")
        if not (
            isinstance(start_seconds, (int, float))
            and not isinstance(start_seconds, bool)
            and isfinite(start_seconds)
            and start_seconds >= 0
        ):
            start_seconds = None
        catalog.append(
            {
                "source_index": index,
                "start_seconds": start_seconds,
                "text": _excerpt(text, excerpt_characters),
            }
        )
    if not catalog:
        raise ValueError("Spine source catalog requires transcript segments")
    return catalog


def validate_spine_plan(
    plan: Mapping[str, Any],
    segments: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Validate the model-owned structure before it reaches the renderer."""

    if not isinstance(plan, Mapping) or not isinstance(plan.get("chapters"), list):
        raise ValueError("Spine plan must contain a chapters array")
    if not 1 <= len(plan["chapters"]) <= 24:
        raise ValueError("Spine plan must contain 1-24 chapters")
    max_index = len(segments) - 1
    if max_index < 0:
        raise ValueError("Spine plan requires transcript segments")

    normalized: list[dict[str, Any]] = []
    previous_chapter_start = -1
    groups: list[str | None] = []
    for chapter_index, raw_chapter in enumerate(plan["chapters"]):
        chapter = _mapping(raw_chapter, f"chapter {chapter_index}")
        title = _text(chapter.get("title"), f"chapter {chapter_index} title", maximum=96)
        start = _source_index(
            chapter.get("start_source_index"),
            f"chapter {chapter_index} start_source_index",
            max_index,
        )
        end = _source_index(
            chapter.get("end_source_index"),
            f"chapter {chapter_index} end_source_index",
            max_index,
        )
        if start > end:
            raise ValueError(f"chapter {chapter_index} source range is reversed")
        if start < previous_chapter_start:
            raise ValueError("Spine chapters must follow transcript order")
        previous_chapter_start = start
        group = chapter.get("group")
        if group is not None:
            group = _text(group, f"chapter {chapter_index} group", maximum=96)
        groups.append(group)

        raw_topics = chapter.get("topics")
        if not isinstance(raw_topics, list) or not 1 <= len(raw_topics) <= 24:
            raise ValueError(f"chapter {chapter_index} must contain 1-24 topics")
        topics: list[dict[str, Any]] = []
        previous_topic_start = start
        for topic_index, raw_topic in enumerate(raw_topics):
            topic = _mapping(raw_topic, f"chapter {chapter_index} topic {topic_index}")
            topic_title = _text(
                topic.get("title"),
                f"chapter {chapter_index} topic {topic_index} title",
                maximum=96,
            )
            focus = _text(
                topic.get("focus"),
                f"chapter {chapter_index} topic {topic_index} focus",
                maximum=800,
            )
            summary_sentence = (
                _text(topic.get("summary_sentence"), "topic summary_sentence", maximum=1200)
                if "preview" not in chapter or "summary_sentence" in topic else None
            )
            topic_start = _source_index(
                topic.get("start_source_index"),
                f"chapter {chapter_index} topic {topic_index} start_source_index",
                max_index,
            )
            topic_end = _source_index(
                topic.get("end_source_index"),
                f"chapter {chapter_index} topic {topic_index} end_source_index",
                max_index,
            )
            if topic_start > topic_end:
                raise ValueError(
                    f"chapter {chapter_index} topic {topic_index} source range is reversed"
                )
            if topic_start < start or topic_end > end:
                raise ValueError(
                    f"chapter {chapter_index} topic {topic_index} lies outside its chapter"
                )
            if topic_start < previous_topic_start:
                raise ValueError(
                    f"chapter {chapter_index} topics must follow transcript order"
                )
            previous_topic_start = topic_start
            topics.append(
                {
                    "title": topic_title,
                    "focus": focus,
                    **({"summary_sentence": summary_sentence} if summary_sentence else {}),
                    "start_source_index": topic_start,
                    "end_source_index": topic_end,
                }
            )
        normalized.append(
            {
                "title": title,
                "start_source_index": start,
                "end_source_index": end,
                "topics": topics,
                **({"preview": _text(chapter["preview"], "chapter preview", maximum=2400)}
                   if "preview" in chapter else {}),
                **({"group": group} if group is not None else {}),
            }
        )

    if any(group is not None for group in groups) and any(group is None for group in groups):
        raise ValueError("Spine plan cannot mix grouped and ungrouped chapters")
    if groups and any(
        groups[index] != groups[index - 1] and groups[index] in groups[:index]
        for index in range(1, len(groups))
    ):
        raise ValueError("Spine groups must contain adjacent chapters")
    result = {"chapters": normalized}
    if "editorial_profile" in plan:
        profile = _mapping(plan["editorial_profile"], "editorial_profile")
        if profile.get("format") not in {
            "news_digest", "thematic_analysis", "interview", "narrative", "mixed"
        }:
            raise ValueError("Invalid editorial format")
        result["editorial_profile"] = {
            "format": profile["format"],
            "reason": _text(profile.get("reason"), "editorial profile reason", maximum=800),
        }
    return result


def assemble_spine_output(
    renderer_output: Mapping[str, Any],
    plan: Mapping[str, Any],
    *,
    episode_title: str,
    segments: Sequence[Mapping[str, Any]],
    transcript: str,
) -> dict[str, Any]:
    """Lock outline and hierarchy, while retaining only renderer-authored facts."""

    locked_plan = validate_spine_plan(plan, segments)
    if not isinstance(renderer_output, Mapping):
        raise ValueError("Spine renderer output must be a JSON object")
    for field in KNOWLEDGE_OUTPUT_FIELDS:
        if field == "outline":
            continue
        if field not in renderer_output:
            raise ValueError(f"Spine renderer output is missing {field}")
    if not isinstance(renderer_output.get("summary"), str):
        raise ValueError("Spine renderer summary must be text")
    for field in KNOWLEDGE_OUTPUT_FIELDS:
        if field not in {"summary", "outline", "mindmap"} and not isinstance(
            renderer_output.get(field), list
        ):
            raise ValueError(f"Spine renderer {field} must be an array")

    raw_mindmap = _mapping(renderer_output.get("mindmap"), "mindmap")
    raw_chapters = raw_mindmap.get("children")
    if not isinstance(raw_chapters, list) or len(raw_chapters) != len(locked_plan["chapters"]):
        raise ValueError("Spine renderer changed the chapter count")

    chapters: list[dict[str, Any]] = []
    for chapter_index, (locked, raw_chapter) in enumerate(
        zip(locked_plan["chapters"], raw_chapters, strict=True)
    ):
        chapter = _mapping(raw_chapter, f"rendered chapter {chapter_index}")
        if chapter.get("chapter_index") != chapter_index:
            raise ValueError("Spine renderer returned an unexpected chapter index")
        raw_topics = chapter.get("children")
        if not isinstance(raw_topics, list) or len(raw_topics) != len(locked["topics"]):
            raise ValueError(f"Spine renderer changed topics in chapter {chapter_index}")
        topics: list[dict[str, Any]] = []
        for topic_index, (locked_topic, raw_topic) in enumerate(
            zip(locked["topics"], raw_topics, strict=True)
        ):
            topic = _mapping(
                raw_topic,
                f"rendered chapter {chapter_index} topic {topic_index}",
            )
            if topic.get("topic_index") != topic_index:
                raise ValueError("Spine renderer returned an unexpected topic index")
            raw_facts = topic.get("children")
            if not isinstance(raw_facts, list) or not raw_facts:
                raise ValueError(
                    f"Spine renderer must provide a fact for chapter {chapter_index} "
                    f"topic {topic_index}"
                )
            facts: list[dict[str, Any]] = []
            for fact_index, raw_fact in enumerate(raw_facts):
                fact = _mapping(
                    raw_fact,
                    f"rendered chapter {chapter_index} topic {topic_index} fact {fact_index}",
                )
                name = _text(
                    fact.get("name"),
                    f"rendered fact {chapter_index}/{topic_index}/{fact_index}",
                    maximum=1200,
                )
                normalized_fact: dict[str, Any] = {"name": name}
                source_quote = fact.get("source_quote")
                if source_quote is not None:
                    source_quote = _text(
                        source_quote,
                        f"rendered fact {chapter_index}/{topic_index}/{fact_index} source_quote",
                        maximum=1600,
                    )
                    if _compact(source_quote) not in _compact(transcript):
                        raise ValueError(
                            f"rendered fact {chapter_index}/{topic_index}/{fact_index} "
                            "source_quote is not in the transcript"
                        )
                    normalized_fact["source_quote"] = source_quote
                facts.append(normalized_fact)
            topics.append({"name": locked_topic["title"], "children": facts})
        chapters.append(
            {
                "kind": "chapter",
                "name": locked["title"],
                "timestamp": _timestamp(segments, locked["start_source_index"]),
                "children": topics,
            }
        )

    roots = _group_chapters(chapters, locked_plan["chapters"])
    return {
        "summary": renderer_output["summary"].strip(),
        "takeaways": deepcopy(renderer_output["takeaways"]),
        "outline": build_spine_outline(locked_plan, segments),
        "mindmap": {"name": episode_title, "children": roots},
        "keywords": deepcopy(renderer_output["keywords"]),
        "highlights": deepcopy(renderer_output["highlights"]),
        "qa": deepcopy(renderer_output["qa"]),
        "coverage": deepcopy(renderer_output["coverage"]),
    }


def build_spine_outline(
    plan: Mapping[str, Any],
    segments: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    """Build the visible outline from the same chapter/topic plan as the map."""

    result: list[dict[str, Any]] = []
    for chapter in plan["chapters"]:
        preview = chapter.get("preview")
        if preview is None:
            sentences = [str(topic["summary_sentence"]).strip() for topic in chapter["topics"]]
            preview = "".join(_sentence_end(sentence) for sentence in sentences)
        result.append(
            {
                "title": chapter["title"],
                "start_seconds": _timestamp(segments, chapter["start_source_index"]),
                "preview": preview,
                **({"group": chapter["group"]} if chapter.get("group") else {}),
            }
        )
    return result


def _group_chapters(
    chapters: list[dict[str, Any]], plan_chapters: Sequence[Mapping[str, Any]]
) -> list[dict[str, Any]]:
    groups = [chapter.get("group") for chapter in plan_chapters]
    if not any(groups):
        return chapters
    roots: list[dict[str, Any]] = []
    for group in dict.fromkeys(groups):
        grouped = [
            chapter
            for chapter, chapter_group in zip(chapters, groups, strict=True)
            if chapter_group == group
        ]
        roots.append(
            {
                "kind": "group",
                "name": group,
                "timestamp": grouped[0]["timestamp"],
                "children": grouped,
            }
        )
    return roots


def _mapping(value: Any, field: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ValueError(f"{field} must be an object")
    return value


def _text(value: Any, field: str, *, maximum: int) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} must be nonempty text")
    value = value.strip()
    if len(value) > maximum:
        raise ValueError(f"{field} is too long")
    return value


def _source_index(value: Any, field: str, maximum: int) -> int:
    if type(value) is not int or not 0 <= value <= maximum:
        raise ValueError(f"{field} must be an in-range integer")
    return value


def _timestamp(segments: Sequence[Mapping[str, Any]], index: int) -> float | int | None:
    value = segments[index].get("start_seconds")
    if (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and isfinite(value)
        and value >= 0
    ):
        return value
    return None


def _excerpt(value: str, maximum: int) -> str:
    nonspace = 0
    for index, char in enumerate(value):
        if not char.isspace():
            nonspace += 1
        if nonspace >= maximum:
            return value[: index + 1]
    return value


def _compact(value: str) -> str:
    return "".join(value.split())


def _sentence_end(value: str) -> str:
    return value if value.endswith(("。", "！", "？", ".", "!", "?")) else f"{value}。"
