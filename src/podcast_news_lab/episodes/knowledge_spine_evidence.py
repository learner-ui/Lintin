"""Resolve spine references through existing complete-support/display semantics."""

import re
from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any

from .knowledge_chapters import chapter_nodes
from .knowledge_evidence_excerpt import attach_evidence_excerpt
from .knowledge_highlights import render_highlight_quote


def reading_draft_with_sources(
    draft: Mapping[str, Any], plan: Mapping[str, Any],
    segments: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Place untouched original context beside every claim for the source editor."""
    def context(indices):
        valid = [i for i in indices if type(i) is int and 0 <= i < len(segments)]
        nearby = sorted({j for i in valid for j in (i - 1, i, i + 1)
                         if 0 <= j < len(segments)})
        return [{"source_index": i, "text": segments[i]["text"], "selected": i in valid}
                for i in nearby]

    def annotate(value):
        if isinstance(value, list):
            return [annotate(item) for item in value]
        if not isinstance(value, Mapping):
            return value
        result = {key: annotate(item) for key, item in value.items()}
        indices = value.get("source_indices")
        if isinstance(indices, list):
            result["source_context"] = context(indices)
        return result

    result = annotate(draft)
    result["summary_source_context"] = context(draft.get("summary_source_indices") or [])
    result["chapter_previews_to_check"] = [
        {"chapter_index": i, "preview": chapter["preview"],
         "source_context": context(range(chapter["start_source_index"],
                                         chapter["end_source_index"] + 1))}
        for i, chapter in enumerate(plan["chapters"])
    ]
    return result


def materialize_reading_output(
    raw: Mapping[str, Any], segments: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Map internal source units to the existing DTO and extract real highlights."""
    output = deepcopy(dict(raw))

    def indices(value, field):
        if (not isinstance(value, list) or not value
                or any(type(i) is not int or not 0 <= i < len(segments) for i in value)
                or len(set(value)) != len(value)):
            raise ValueError(f"{field} requires nonempty unique original source indices")
        return value

    indices(output.get("summary_source_indices"), "summary")
    takeaways = output.get("takeaways")
    if not isinstance(takeaways, list) or not takeaways:
        raise ValueError("Reading takeaways must contain source-backed objects")
    texts = []
    for item in takeaways:
        if not isinstance(item, Mapping) or not str(item.get("text") or "").strip():
            raise ValueError("Reading takeaway requires text and original source indices")
        indices(item.get("source_indices"), "takeaway")
        texts.append(item["text"].strip())
    output["takeaways"] = texts
    for item in output.get("highlights") or []:
        selected = indices(item.get("source_indices"), "highlight")
        if selected != list(range(selected[0], selected[-1] + 1)):
            raise ValueError("Highlight source indices must be consecutive and ascending")
        if "quote" in item:
            item["text"] = render_highlight_quote(
                item, [segments[i] for i in selected],
            )["text"]
            continue
        text = " ".join(str(segments[i]["text"]).strip() for i in selected)
        # ASR commonly inserts a space between every Chinese character. Remove
        # only that layout noise; never change words, punctuation, or qualifiers.
        item["text"] = re.sub(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", "", text)
    return output


def resolve_spine_evidence(
    output: dict[str, Any], raw: Mapping[str, Any], plan: Mapping[str, Any],
    segments: Sequence[Mapping[str, Any]],
) -> dict[str, Any]:
    """Reject invented or out-of-topic references; retain every selected full segment."""

    def attach(item, authored, *, field, start, end, owner):
        indices = authored.get("source_indices")
        if not isinstance(indices, list) or not indices:
            raise ValueError(f"{field} requires complete source_indices")
        if any(type(index) is not int or not start <= index <= end for index in indices):
            raise ValueError(
                f"{field} source indices {indices} lie outside permitted window [{start}, {end}]"
            )
        if len(set(indices)) != len(indices):
            raise ValueError(f"{field} repeats source indices")
        if any(key in authored for key in (
            "source_quote", "source_evidence", "source_quote_kind", "source_segment_ids",
        )):
            raise ValueError(f"{field} cannot author server-owned evidence")
        rows = []
        for index in indices:
            segment = segments[index]
            if not str(segment.get("text") or "").strip() or not segment.get("id"):
                raise ValueError(f"{field} references an empty source")
            rows.append({
                "text": segment["text"], "start_seconds": segment.get("start_seconds"),
                "_source_segment_ids": [str(segment["id"])], "_owner_topic": owner,
            })
        item.pop("source_indices", None)
        display_index = next((index for index, row in enumerate(rows)
                              if 12 <= len("".join(row["text"].split())) <= 800), None)
        if display_index is None:
            display_index = next((index for index, row in enumerate(rows)
                                  if len("".join(row["text"].split())) >= 12), None)
        if display_index is None:
            raise ValueError(f"{field} has no selected support usable as a display excerpt")
        attach_evidence_excerpt(item, rows, field=field, display_unit_index=display_index,
                                allow_long_unit=True)
        item["source_segment_ids"] = [str(segments[index]["id"]) for index in indices]
        item["start_seconds"] = rows[display_index]["start_seconds"]
        if field.startswith("highlights ") and "quote" in authored:
            selected_quote = render_highlight_quote(authored, rows)
            item["text"] = selected_quote["text"]
            item["source_quote"] = selected_quote["source_quote"]
            item["source_evidence"]["display_unit_index"] = selected_quote["display_unit_index"]
            item["source_evidence"]["display_span"] = selected_quote["display_span"]
            item["source_evidence"]["display_span_coordinate"] = "unit-text-unicode-codepoints-v1"
            if "display_cleanup" in selected_quote:
                item["source_evidence"]["display_cleanup"] = selected_quote["display_cleanup"]
            if "display_rendition" in selected_quote:
                item["source_evidence"]["display_rendition"] = selected_quote["display_rendition"]
                context = authored.get("display_context_indices", indices)
                if (not isinstance(context, list) or not context
                        or any(type(i) is not int or not 0 <= i < len(segments) for i in context)):
                    raise ValueError("Highlight display context needs original source rows")
                selected_quote["display_rendition"]["context_units"] = [
                    {"text": segments[i]["text"],
                     "start_seconds": segments[i].get("start_seconds"),
                     "source_segment_ids": [str(segments[i]["id"])]}
                    for i in context
                ]
            item.pop("cleanup_edits", None)
            item.pop("punctuation_edits", None)
            item.pop("display_quote", None)
            item.pop("display_mode", None)
            item.pop("display_context_indices", None)
            item["start_seconds"] = rows[selected_quote["display_unit_index"]]["start_seconds"]
            item.pop("quote", None)

    for ci, (_, chapter) in enumerate(chapter_nodes(output["mindmap"])):
        for ti, topic in enumerate(chapter["children"]):
            locked = plan["chapters"][ci]["topics"][ti]
            authored = raw["mindmap"]["children"][ci]["children"][ti]["children"]
            for fi, (fact, source) in enumerate(zip(topic["children"], authored, strict=True)):
                attach(fact, source, field=f"fact {ci}/{ti}/{fi}",
                       start=locked["start_source_index"], end=locked["end_source_index"],
                       owner=[ci, ti])
    for field in ("qa", "keywords", "highlights"):
        for index, (item, authored) in enumerate(zip(output[field], raw[field], strict=True)):
            if not isinstance(item, dict) or not isinstance(authored, Mapping):
                raise ValueError(f"{field} requires objects")
            required = {"qa": ("question", "answer"), "keywords": ("term", "description"),
                        "highlights": ("text", "reason")}[field]
            if any(not isinstance(item.get(key), str) or not item[key].strip()
                   for key in required):
                raise ValueError(f"{field} missing required content")
            attach(item, authored, field=f"{field} {index}", start=0,
                   end=len(segments) - 1, owner=["episode"])
            if field == "keywords":
                item["keyword"] = item.pop("term")
                item["explanation"] = item.pop("description")
    return output
