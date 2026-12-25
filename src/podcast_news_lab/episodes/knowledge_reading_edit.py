"""Small original-source copyediting packets for the seven reading derivatives."""

from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any

from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate

from .knowledge_highlights import (
    highlight_quote_between,
    highlight_quote_candidates,
    punctuate_highlight_candidate,
    render_highlight_quote,
    select_highlight_quote,
)


def reading_edit_items(
    draft: Mapping[str, Any], plan: Mapping[str, Any],
    segments: Sequence[Mapping[str, Any]],
    *, quote_candidates: bool = False, extended_highlight_context: bool = False,
    sentence_quote_options: bool = False,
) -> list[dict[str, Any]]:
    """Keep each item next to its complete topic context; do not summarize sources."""
    items = []
    topics = [t for c in plan["chapters"] for t in c["topics"]]

    def add(identity, kind, content, selected, window=None):
        if window is None:
            valid = [i for i in selected if type(i) is int and 0 <= i < len(segments)]
            # A quote's best standalone sentence can occur later in the same
            # answer. Two ASR rows often cover only a few seconds of a talk.
            radius = (12 if (quote_candidates or extended_highlight_context)
                      and kind == "highlights" else 2)
            source_indices = {j for i in valid for j in range(max(0, i - radius),
                                                               min(len(segments), i + radius + 1))}
            for topic in topics:
                start, end = topic["start_source_index"], topic["end_source_index"]
                if any(start <= i <= end for i in valid):
                    source_indices.update(range(start, end + 1))
        else:
            source_indices = set(range(window[0], window[1] + 1))
        if not source_indices:
            raise ValueError(f"Reading item {identity} has no original context")
        items.append({
            "id": identity, "kind": kind,
            "source": [{"source_index": i,
                        "text": normalize_cleanup_candidate(str(segments[i]["text"]))}
                       for i in sorted(source_indices)],
            "draft": content,
            "source_indices": selected or [min(source_indices)],
        })

    for ci, chapter in enumerate(plan["chapters"]):
        add(f"chapter/{ci}", "outline", {"title": chapter["title"],
                                        "preview": chapter["preview"]}, [],
            (chapter["start_source_index"], chapter["end_source_index"]))
        for ti, topic in enumerate(chapter["topics"]):
            window = (topic["start_source_index"], topic["end_source_index"])
            add(f"topic/{ci}/{ti}", "topic_title", {"title": topic["title"]}, [], window)
            facts = draft["mindmap"]["children"][ci]["children"][ti]["children"]
            for fi, fact in enumerate(facts):
                add(f"fact/{ci}/{ti}/{fi}", "mindmap_fact", {"name": fact["name"]},
                    fact["source_indices"], window)
    for field, keys in (("takeaways", ("text",)), ("qa", ("question", "answer")),
                        ("keywords", ("term", "description")), ("highlights", ("reason",))):
        for i, item in enumerate(draft[field]):
            content = {key: item[key] for key in keys}
            if field == "highlights" and "quote" in item:
                content["quote"] = item["quote"]
            add(f"{field}/{i}", field, content, item["source_indices"])
            if quote_candidates and field == "highlights" and "quote" in content:
                items[-1]["quote_candidates"] = highlight_quote_candidates(
                    items[-1]["source"], sentences_only=sentence_quote_options,
                )
    return items


def reading_edit_batches(items: Sequence[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Bound attention by item count and source size; never truncate an item's source."""
    batches, batch, characters = [], [], 0
    for item in items:
        size = sum(len(row["text"]) for row in item["source"])
        if batch and (len(batch) >= 5 or characters + size > 24_000):
            batches.append(batch)
            batch, characters = [], 0
        batch.append(item)
        characters += size
    if batch:
        batches.append(batch)
    return batches


def reading_copyedit_batches(items: Sequence[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Keep source quotations out of the general preserve-information editing task."""
    ordinary = [item for item in items if item["kind"] != "highlights"]
    highlights = [item for item in items if item["kind"] == "highlights"]
    return reading_edit_batches(ordinary) + reading_edit_batches(highlights)


def validate_reading_edits(
    output: Mapping[str, Any], items: Sequence[dict[str, Any]],
    *, faithful_highlight_display: bool = False,
) -> dict[str, Any]:
    output = deepcopy(dict(output))
    edits = output.get("edits")
    if not isinstance(edits, list) or len(edits) != len(items):
        raise ValueError("Reading editor must retain every item")
    for item, edit in zip(items, edits, strict=True):
        if not isinstance(edit, Mapping) or edit.get("id") != item["id"]:
            raise ValueError("Reading editor changed item identity or order")
        indices = edit.get("source_indices")
        source = {row["source_index"]: row for row in item["source"]}
        if (not isinstance(indices, list) or not indices
                or any(type(i) is not int or i not in source for i in indices)
                or len(set(indices)) != len(indices)):
            raise ValueError(
                f"Reading editor {item['id']} needs nonempty unique source_indices from "
                f"its supplied source; returned {indices}, allowed {sorted(source)}"
            )
        if item["kind"] == "highlights" and indices != list(range(indices[0], indices[-1] + 1)):
            raise ValueError("Highlight source indices must be consecutive and ascending")
        content = edit.get("content")
        if (item["kind"] == "highlights" and faithful_highlight_display
                and isinstance(content, Mapping) and "display_quote" not in content):
            raise ValueError("Highlight reading editor must return a separate display_quote")
        if (item["kind"] == "highlights" and isinstance(content, Mapping)
                and "quote_start" in content):
            required = {"quote_start", "quote_end", "punctuation_edits", "reason"}
            display_schema = {"quote_start", "quote_end", "display_quote", "reason"}
            if set(content) not in (required, required | {"cleanup_edits"}, display_schema):
                raise ValueError(
                    "Highlight selection needs start, end, punctuation_edits and reason"
                )
            try:
                quote = highlight_quote_between(
                    content["quote_start"], content["quote_end"], [source[i] for i in indices],
                )
                if "cleanup_edits" not in content and "display_quote" not in content:
                    quote = punctuate_highlight_candidate(quote, content["punctuation_edits"])
            except ValueError as exc:
                raise ValueError(f"{item['id']}: {exc}") from exc
            content = {"quote": quote, "reason": content["reason"], **(
                {"cleanup_edits": content["cleanup_edits"],
                 "punctuation_edits": content["punctuation_edits"]}
                if "cleanup_edits" in content else {}
            ), **({"display_quote": content["display_quote"]}
                  if "display_quote" in content else {})}
            edit["content"] = content
        if item["kind"] == "highlights" and isinstance(content, Mapping) and "quote_id" in content:
            candidates = {c["quote_id"]: c for c in item.get("quote_candidates", [])}
            chosen = candidates.get(content["quote_id"])
            if chosen is None or set(content) not in (
                {"quote_id", "reason"}, {"quote_id", "quote", "reason"},
                {"quote_id", "punctuation_edits", "reason"},
                {"quote_id", "display_quote", "reason"},
            ):
                raise ValueError(f"{item['id']}: choose one supplied quote_id and reason")
            quote = content.get("quote", chosen["text"])
            if "punctuation_edits" in content:
                quote = punctuate_highlight_candidate(quote, content["punctuation_edits"])
            if quote != chosen["text"]:
                # Selection fixes the words and boundaries. The editor may only
                # repair ASR punctuation inside that exact selected candidate.
                try:
                    selected = select_highlight_quote(quote, [{"text": chosen["text"]}])
                    if selected["display_span"] != select_highlight_quote(
                        chosen["text"], [{"text": chosen["text"]}],
                    )["display_span"]:
                        raise ValueError("quote must retain the whole chosen candidate")
                except ValueError as exc:
                    raise ValueError(
                        f"{item['id']}: {exc}; selected {content['quote_id']} is "
                        f"{chosen['text']!r}; keep every source word, including repetitions"
                    ) from exc
            content = {"quote": quote, "reason": content["reason"],
                       **({"display_quote": content["display_quote"]}
                          if "display_quote" in content else {})}
            edit["content"] = content
        display_fields = ({"cleanup_edits", "punctuation_edits"}
                          if item["kind"] == "highlights" and isinstance(content, Mapping)
                          and "cleanup_edits" in content else set())
        if (item["kind"] == "highlights" and isinstance(content, Mapping)
                and "display_quote" in content):
            display_fields.add("display_quote")
            if faithful_highlight_display:
                # Set by the selected prompt contract, not by model choice.
                # Cached validated output is rechecked under the same contract.
                display_fields.add("display_mode")
                content["display_mode"] = "faithful_edit"
                display_fields.add("display_context_indices")
                # Names resolved from surrounding speech need traceable support
                # even when the model returns only the quote's narrow rows.
                content["display_context_indices"] = sorted(source)
        if not isinstance(content, Mapping) or set(content) - display_fields != set(item["draft"]):
            raise ValueError("Reading editor changed content fields")
        if any(not isinstance(v, str) or not v.strip()
               for k, v in content.items() if k not in display_fields):
            raise ValueError("Reading editor returned empty content")
        if item["kind"] == "highlights" and "quote" in content:
            try:
                render_highlight_quote(content, [source[i] for i in indices])
            except ValueError as exc:
                raise ValueError(
                    f"{item['id']}: {exc}; copy the exact continuous source wording"
                ) from exc
    return output


def apply_reading_edits(
    draft: Mapping[str, Any], plan: Mapping[str, Any], edits: Sequence[Mapping[str, Any]],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Apply only authored text/source edits; keep chapter and topic identity shared."""
    result, final_plan = deepcopy(dict(draft)), deepcopy(dict(plan))
    for edit in edits:
        parts = edit["id"].split("/")
        kind, indices = parts[0], [int(i) for i in parts[1:]]
        if kind == "chapter":
            target = final_plan["chapters"][indices[0]]
        elif kind == "topic":
            target = final_plan["chapters"][indices[0]]["topics"][indices[1]]
        elif kind == "fact":
            ci, ti, fi = indices
            target = result["mindmap"]["children"][ci]["children"][ti]["children"][fi]
        else:
            target = result[kind][indices[0]]
        target.update(edit["content"])
        if kind not in {"chapter", "topic"}:
            target["source_indices"] = edit["source_indices"]
    result["chapter_previews"] = [chapter["preview"] for chapter in final_plan["chapters"]]
    return result, final_plan
