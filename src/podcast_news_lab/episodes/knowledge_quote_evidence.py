"""Resolve exact model-selected evidence phrases inside server-owned windows."""

import re
from collections.abc import Mapping
from copy import deepcopy
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import chapter_nodes
from podcast_news_lab.episodes.knowledge_evidence_excerpt import attach_evidence_excerpt
from podcast_news_lab.episodes.knowledge_source_windows import bounded_prompt_source_text


def match_quote(quote: Any, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not isinstance(quote, str):
        raise ValueError("Evidence quote must be text")
    key = "".join(quote.split())
    if not 12 <= len(key) <= 800:
        raise ValueError("Evidence quote must contain 12 to 800 nonspace characters")
    chunks = ["".join(str(row["text"]).split()) for row in rows]
    joined = "".join(chunks)
    start = joined.find(key)
    if start < 0:
        raise ValueError("Evidence quote is absent from its permitted source window")
    if joined.find(key, start + 1) >= 0:
        raise ValueError("Evidence quote is ambiguous; supply a longer exact passage")
    end, offset, matches = start + len(key), 0, []
    for row, chunk in zip(rows, chunks, strict=True):
        next_offset = offset + len(chunk)
        if next_offset > start and offset < end:
            matches.append(row)
        offset = next_offset
    if not matches or len(matches) > 12:
        raise ValueError("Evidence quote must resolve to 1 to 12 source fragments")
    return matches


def quote_expansion_payload(
    plan: Mapping[str, Any],
    *,
    include_source_tokens: bool = False,
    include_allowed_source_indices: bool = False,
    bounded_source_text: bool = False,
) -> dict[str, Any]:
    """Expose bounded evidence while optionally retaining server-made tokens.

    v40 intentionally hides source identifiers and asks the model to copy an
    exact quote. v41 keeps opaque topic-local tokens in the prompt so the model
    only has to select an identifier that the server can resolve.
    """

    payload = deepcopy(dict(plan))
    evidence: dict[float, dict[str, Any]] = {}
    for chapter in payload["outline"]:
        for topic in chapter["topics"]:
            if not include_allowed_source_indices:
                topic.pop("allowed_source_indices", None)
            for row in topic["source_window"]:
                if bounded_source_text:
                    row["text"] = bounded_prompt_source_text(row["text"])
                row.pop("_source_segment_ids", None)
                evidence.setdefault(row["start_seconds"], deepcopy(row))
                if not include_source_tokens:
                    row.pop("source_index", None)
    global_keys = ("start_seconds", "text", "source_index") if include_source_tokens else (
        "start_seconds",
        "text",
    )
    payload["global_evidence_window"] = [
        {key: row[key] for key in global_keys}
        for _time, row in sorted(evidence.items())
    ]
    return payload


_COMPACT_TOPIC_TOKEN = re.compile(r"^t_[a-z2-7]{10}$")
_COMPACT_GLOBAL_TOKEN = re.compile(r"^g_[a-z2-7]{10}$")
_DETERMINISTIC_TOPIC_TOKEN = re.compile(r"^t\d+_\d+_\d+$")
_DETERMINISTIC_GLOBAL_TOKEN = re.compile(r"^g\d+$")


def compact_token_evidence_payload(plan: Mapping[str, Any]) -> dict[str, Any]:
    """Strip v43 server provenance while retaining distinct model token catalogs."""

    payload = deepcopy(dict(plan))
    for chapter in payload.get("outline", []):
        for topic in chapter.get("topics", []):
            topic.pop("topic_boundary_segment_id", None)
            topic.pop("support_source_segment_range", None)
            topic["source_window"] = [
                {
                    key: row[key]
                    for key in ("source_index", "start_seconds", "text")
                }
                for row in topic.get("source_window", [])
            ]

    global_rows: list[dict[str, Any]] = []
    for row in payload.get("global_evidence_window", []):
        owner = row.get("_owner_topic")
        if (
            not isinstance(owner, list)
            or len(owner) != 2
            or type(owner[0]) is not int
            or type(owner[1]) is not int
        ):
            raise ValueError("Compact global evidence unit has an invalid owner topic")
        global_rows.append(
            {
                "source_index": row["source_index"],
                "start_seconds": row["start_seconds"],
                "text": row["text"],
                "owner_topic": {
                    "chapter_index": owner[0],
                    "topic_index": owner[1],
                },
            }
        )
    if not global_rows:
        raise ValueError("Compact global evidence payload cannot be empty")
    payload["global_evidence_window"] = global_rows
    return payload


def deterministic_token_evidence_payload(
    plan: Mapping[str, Any], *, include_quote_budget: bool = False,
    source_bounded_evidence: bool = False,
    separate_display_excerpt: bool = False,
) -> dict[str, Any]:
    """Expose v44's short, enumerable catalogs without server-only provenance."""

    payload = deepcopy(dict(plan))
    for chapter in payload.get("outline", []):
        for topic in chapter.get("topics", []):
            topic.pop("topic_boundary_segment_id", None)
            topic.pop("support_source_segment_range", None)
            topic["source_window"] = [
                {
                    key: row[key]
                    for key in ("source_index", "start_seconds", "text")
                }
                for row in topic.get("source_window", [])
            ]

    global_rows: list[dict[str, Any]] = []
    for row in payload.get("global_evidence_window", []):
        owner = row.get("_owner_topic")
        if (
            not isinstance(owner, list)
            or len(owner) != 2
            or type(owner[0]) is not int
            or type(owner[1]) is not int
        ):
            raise ValueError("Deterministic global evidence unit has an invalid owner topic")
        global_rows.append(
            {
                "source_index": row["source_index"],
                "start_seconds": row["start_seconds"],
                "text": row["text"],
                "owner_topic": {
                    "chapter_index": owner[0],
                    "topic_index": owner[1],
                },
            }
        )
    if not global_rows:
        raise ValueError("Deterministic global evidence payload cannot be empty")
    payload["global_evidence_window"] = global_rows
    if include_quote_budget:
        payload["quote_budget"] = {
            "min_nonspace_characters": 12,
            "max_nonspace_characters": 800,
            "fact_max_units": None if source_bounded_evidence else 4,
            "derived_max_units": None if source_bounded_evidence else 6,
            "combination_length": "sum_of_selected_unit_nonspace_characters",
        }
        windows = [global_rows] + [
            topic["source_window"]
            for chapter in payload.get("outline", [])
            for topic in chapter.get("topics", [])
        ]
        for window in windows:
            for row in window:
                row["nonspace_characters"] = len("".join(row["text"].split()))
    if separate_display_excerpt:
        payload.pop("quote_budget", None)
        payload["evidence_contract"] = {
            "support": "all necessary unique units in the permitted catalog; no fixed count",
            "display_source_index": "one member of source_indices; display anchor, not full proof",
            "display_min_nonspace_characters": 12,
            "display_max_nonspace_characters": 800,
            "complete_support_preserved": True,
        }
    return payload


def _validated_compact_unit(
    row: Any,
    *,
    namespace: str,
    owner: tuple[int, int],
    token_pattern: re.Pattern[str] | None = None,
) -> dict[str, Any]:
    if not isinstance(row, Mapping):
        raise ValueError("Compact evidence units must be objects")
    token = row.get("source_index")
    pattern = token_pattern or (
        _COMPACT_TOPIC_TOKEN if namespace == "topic" else _COMPACT_GLOBAL_TOKEN
    )
    if not isinstance(token, str) or pattern.fullmatch(token) is None:
        raise ValueError(f"Compact {namespace} evidence token has an invalid namespace")
    text = row.get("text")
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Compact evidence unit text cannot be empty")
    start_seconds = row.get("start_seconds")
    if (
        isinstance(start_seconds, bool)
        or not isinstance(start_seconds, (int, float))
        or start_seconds < 0
    ):
        raise ValueError("Compact evidence unit requires a nonnegative start time")
    segment_ids = row.get("_source_segment_ids")
    if (
        not isinstance(segment_ids, list)
        or not segment_ids
        or any(not isinstance(segment_id, str) or not segment_id for segment_id in segment_ids)
        or len(set(segment_ids)) != len(segment_ids)
    ):
        raise ValueError("Compact evidence unit requires unique source segment IDs")
    unit_owner = row.get("_owner_topic")
    if unit_owner != [owner[0], owner[1]]:
        raise ValueError("Compact evidence unit owner does not match its topic")
    if type(row.get("_source_order")) is not int or row["_source_order"] < 0:
        raise ValueError("Compact evidence unit has an invalid source order")
    if type(row.get("_unit_order")) is not int or row["_unit_order"] < 0:
        raise ValueError("Compact evidence unit has an invalid unit order")
    return dict(row)


def _compact_token_catalog(plan: Mapping[str, Any]) -> tuple[
    dict[str, dict[str, Any]],
    dict[tuple[int, int], set[str]],
    dict[str, dict[str, Any]],
    dict[str, int],
]:
    """Validate and index v43's disjoint topic/global token namespaces."""

    topic_rows: dict[str, dict[str, Any]] = {}
    topic_tokens: dict[tuple[int, int], set[str]] = {}
    topic_source_ids: dict[tuple[int, int], set[str]] = {}
    ordered_topic_rows: list[dict[str, Any]] = []
    for chapter_index, chapter in enumerate(plan.get("outline", [])):
        for topic_index, topic in enumerate(chapter.get("topics", [])):
            owner = (chapter_index, topic_index)
            rows = [
                _validated_compact_unit(row, namespace="topic", owner=owner)
                for row in topic.get("source_window", [])
            ]
            tokens = [str(row["source_index"]) for row in rows]
            allowed = topic.get("allowed_source_indices")
            if not rows or allowed != tokens:
                raise ValueError("Compact topic allowlist must exactly match its evidence units")
            if len(set(tokens)) != len(tokens) or any(token in topic_rows for token in tokens):
                raise ValueError("Compact topic evidence tokens must be unique")
            topic_rows.update(zip(tokens, rows, strict=True))
            topic_tokens[owner] = set(tokens)
            topic_source_ids[owner] = {
                segment_id for row in rows for segment_id in row["_source_segment_ids"]
            }
            ordered_topic_rows.extend(rows)

    if not topic_rows:
        raise ValueError("Compact token evidence requires topic units")
    source_positions: dict[str, int] = {}
    for row in sorted(
        ordered_topic_rows,
        key=lambda item: (int(item["_source_order"]), int(item["_unit_order"])),
    ):
        for segment_id in row["_source_segment_ids"]:
            source_positions.setdefault(segment_id, len(source_positions))

    global_rows: dict[str, dict[str, Any]] = {}
    for raw_row in plan.get("global_evidence_window", []):
        if not isinstance(raw_row, Mapping):
            raise ValueError("Compact global evidence units must be objects")
        owner_value = raw_row.get("_owner_topic")
        if (
            not isinstance(owner_value, list)
            or len(owner_value) != 2
            or type(owner_value[0]) is not int
            or type(owner_value[1]) is not int
        ):
            raise ValueError("Compact global evidence unit has an invalid owner topic")
        owner = (owner_value[0], owner_value[1])
        if owner not in topic_tokens:
            raise ValueError("Compact global evidence unit references an unknown owner topic")
        row = _validated_compact_unit(raw_row, namespace="global", owner=owner)
        token = str(row["source_index"])
        if token in global_rows or token in topic_rows:
            raise ValueError("Compact global evidence tokens must be unique and isolated")
        if not set(row["_source_segment_ids"]).issubset(topic_source_ids[owner]):
            raise ValueError("Compact global evidence crosses its owner topic")
        global_rows[token] = row
    if not global_rows:
        raise ValueError("Compact token evidence requires global units")
    return topic_rows, topic_tokens, global_rows, source_positions


def _resolve_compact_tokens(
    values: Any,
    *,
    allowed: set[str],
    rows: Mapping[str, Mapping[str, Any]],
    opposite_namespace: Mapping[str, Mapping[str, Any]],
    field: str,
    maximum: int | None,
) -> list[dict[str, Any]]:
    bound = len(allowed) if maximum is None else maximum
    if (
        not isinstance(values, list)
        or not 1 <= len(values) <= bound
        or any(not isinstance(value, str) or not value for value in values)
        or len(set(values)) != len(values)
    ):
        raise ValueError(f"{field} must contain 1-{bound} unique compact evidence tokens")
    if any(value in opposite_namespace for value in values):
        raise ValueError(f"{field} uses the wrong compact evidence namespace")
    if any(value not in allowed for value in values):
        raise ValueError(f"{field} cites an unknown or out-of-scope compact evidence token")
    resolved = [dict(rows[value]) for value in values]
    return sorted(
        resolved,
        key=lambda row: (int(row["_source_order"]), int(row["_unit_order"])),
    )


def _compact_source_refs(
    rows: list[Mapping[str, Any]], source_positions: Mapping[str, int]
) -> tuple[list[str], dict[str, str] | None]:
    all_ids: list[str] = []
    for row in rows:
        unit_ids = list(row["_source_segment_ids"])
        for segment_id in unit_ids:
            if segment_id not in source_positions:
                raise ValueError("Compact evidence resolved an unknown source segment")
            if segment_id not in all_ids:
                all_ids.append(segment_id)
    all_ids.sort(key=source_positions.__getitem__)
    if not all_ids:
        raise ValueError("Compact evidence exceeds the persistent source reference bound")

    runs: list[list[str]] = []
    for segment_id in all_ids:
        if not runs or source_positions[segment_id] != source_positions[runs[-1][-1]] + 1:
            runs.append([segment_id])
        else:
            runs[-1].append(segment_id)
    representatives = [run[0] for run in runs]
    if len(representatives) > 12:
        raise ValueError("Compact evidence exceeds the persistent source reference bound")

    segment_range = None
    if len(runs) == 1 and len(runs[0]) > 1:
        segment_range = {
            "start_segment_id": runs[0][0],
            "end_segment_id": runs[0][-1],
        }
    return representatives, segment_range


def resolve_compact_token_evidence(
    output: Mapping[str, Any],
    plan: Mapping[str, Any],
    *,
    fact_max_units: int | None = 4,
    global_max_units: int | None = 4,
    enforce_qa_single_owner: bool = True,
    separate_display_excerpt: bool = False,
) -> dict[str, Any]:
    """Resolve v43 evidence units into quotes, times, and compact provenance."""

    for value, name in ((fact_max_units, "Fact"), (global_max_units, "Global")):
        if value is not None and (type(value) is not int or not 1 <= value <= 12):
            raise ValueError(f"{name} evidence unit bound must be an integer from 1 to 12")
    resolved = deepcopy(dict(output))
    chapters = chapter_nodes(resolved["mindmap"])
    expected_chapters = plan.get("outline")
    if not isinstance(expected_chapters, list) or len(chapters) != len(expected_chapters):
        raise ValueError("Compact token expansion changed the chapter count")
    topic_rows, topic_tokens, global_rows, source_positions = _compact_token_catalog(plan)

    for chapter_index, ((_, actual_chapter), expected_chapter) in enumerate(
        zip(chapters, expected_chapters, strict=True)
    ):
        topics = actual_chapter.get("children", [])
        expected_topics = expected_chapter.get("topics", [])
        if not isinstance(topics, list) or len(topics) != len(expected_topics):
            raise ValueError("Compact token expansion changed the topic count")
        for topic_index, topic in enumerate(topics):
            facts = topic.get("children", []) if isinstance(topic, dict) else []
            if not isinstance(facts, list) or not facts:
                raise ValueError("Compact token topics must contain fact leaves")
            owner = (chapter_index, topic_index)
            for fact_index, fact in enumerate(facts):
                if not isinstance(fact, dict):
                    raise ValueError("Compact token facts must be objects")
                if any(
                    key in fact
                    for key in (
                        "source_quote",
                        "source_segment_id",
                        "source_segment_ids",
                        "source_segment_range",
                    )
                ):
                    raise ValueError("Compact token facts cannot contain model source fields")
                rows = _resolve_compact_tokens(
                    fact.get("source_indices"),
                    allowed=topic_tokens[owner],
                    rows=topic_rows,
                    opposite_namespace=global_rows,
                    field=f"fact {chapter_index}/{topic_index}/{fact_index}",
                    maximum=fact_max_units,
                )
                field = f"fact {chapter_index}/{topic_index}/{fact_index}"
                if separate_display_excerpt:
                    attach_evidence_excerpt(fact, rows, field=field)
                else:
                    fact["source_quote"] = _canonical_quote(rows, field=field)
                source_ids, segment_range = _compact_source_refs(rows, source_positions)
                fact["source_segment_ids"] = source_ids
                if segment_range is not None:
                    fact["source_segment_range"] = segment_range
                fact.pop("source_indices", None)

    global_tokens = set(global_rows)
    for field in ("keywords", "qa", "highlights"):
        for index, item in enumerate(resolved.get(field, [])):
            if not isinstance(item, dict):
                raise ValueError(f"{field} items must be objects")
            if any(
                key in item
                for key in (
                    "source_quote",
                    "source_segment_id",
                    "source_segment_ids",
                    "source_segment_range",
                )
            ):
                raise ValueError(f"{field} items cannot contain model source fields")
            rows = _resolve_compact_tokens(
                item.get("source_indices"),
                allowed=global_tokens,
                rows=global_rows,
                opposite_namespace=topic_rows,
                field=f"{field}[{index}]",
                maximum=global_max_units,
            )
            if (
                enforce_qa_single_owner
                and field == "qa"
                and len({tuple(row["_owner_topic"]) for row in rows}) != 1
            ):
                raise ValueError(f"qa[{index}] evidence must belong to one owner topic")
            if separate_display_excerpt:
                attach_evidence_excerpt(item, rows, field=f"{field}[{index}]")
                display_index = item["source_evidence"]["display_unit_index"]
                item["start_seconds"] = rows[display_index]["start_seconds"]
            else:
                item["source_quote"] = _canonical_quote(rows, field=f"{field}[{index}]")
                item["start_seconds"] = rows[0]["start_seconds"]
            item.pop("source_indices", None)
            if field == "highlights":
                text = item.get("text")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("Highlight text must be nonempty")
                item["rewrite_kind"] = (
                    "exact"
                    if "".join(text.split()) == "".join(item["source_quote"].split())
                    else "light_edit"
                )
    return resolved


def _legacy_alias(index: int, *, namespace: str) -> str:
    """Make a temporary v43-shaped token for the shared strict resolver."""

    # The alias never leaves this function. It lets v44 reuse the tested
    # source/range resolver without duplicating its persistent mapping logic.
    alphabet = "abcdefghijklmnopqrstuvwxyz234567"
    value = index
    encoded = ""
    for _ in range(10):
        encoded = alphabet[value % len(alphabet)] + encoded
        value //= len(alphabet)
    return f"{'t' if namespace == 'topic' else 'g'}_{encoded}"


def _deterministic_alias_plan(plan: Mapping[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
    """Validate v44 coordinates and translate them to private resolver aliases."""

    alias_plan = deepcopy(dict(plan))
    aliases: dict[str, str] = {}
    used: set[str] = set()
    topic_ordinal = 0
    for chapter_index, chapter in enumerate(alias_plan.get("outline", [])):
        for topic_index, topic in enumerate(chapter.get("topics", [])):
            rows = topic.get("source_window", [])
            tokens: list[str] = []
            for unit_index, row in enumerate(rows):
                token = row.get("source_index")
                expected = f"t{chapter_index}_{topic_index}_{unit_index}"
                if (
                    not isinstance(token, str)
                    or _DETERMINISTIC_TOPIC_TOKEN.fullmatch(token) is None
                    or token != expected
                ):
                    raise ValueError(
                        "Deterministic topic evidence token is not the expected local ordinal"
                    )
                alias = _legacy_alias(topic_ordinal, namespace="topic")
                topic_ordinal += 1
                if alias in used:
                    raise ValueError("Deterministic evidence alias collision")
                used.add(alias)
                aliases[token] = alias
                row["source_index"] = alias
                tokens.append(alias)
            if not rows or topic.get("allowed_source_indices") != [
                f"t{chapter_index}_{topic_index}_{unit_index}"
                for unit_index in range(len(rows))
            ]:
                raise ValueError("Deterministic topic allowlist must match local ordinals")
            topic["allowed_source_indices"] = tokens

    if not aliases:
        raise ValueError("Deterministic token evidence requires topic units")
    global_rows = alias_plan.get("global_evidence_window", [])
    if not global_rows:
        raise ValueError("Deterministic token evidence requires global units")
    for global_index, row in enumerate(global_rows):
        token = row.get("source_index")
        expected = f"g{global_index}"
        if (
            not isinstance(token, str)
            or _DETERMINISTIC_GLOBAL_TOKEN.fullmatch(token) is None
            or token != expected
        ):
            raise ValueError("Deterministic global evidence token is not the expected ordinal")
        alias = _legacy_alias(global_index, namespace="global")
        if alias in used:
            raise ValueError("Deterministic evidence alias collision")
        used.add(alias)
        aliases[token] = alias
        row["source_index"] = alias
    return alias_plan, aliases


def resolve_deterministic_token_evidence(
    output: Mapping[str, Any],
    plan: Mapping[str, Any],
    *,
    fact_max_units: int | None = 4,
    global_max_units: int | None = 4,
    separate_display_excerpt: bool = False,
) -> dict[str, Any]:
    """Resolve v44 short IDs while allowing evidence-backed cross-topic QA."""

    alias_plan, aliases = _deterministic_alias_plan(plan)
    aliased_output = deepcopy(dict(output))

    def replace_tokens(value: Any) -> None:
        if isinstance(value, dict):
            display_index = value.get("display_source_index")
            if isinstance(display_index, str):
                value["display_source_index"] = aliases.get(display_index, display_index)
            source_indices = value.get("source_indices")
            if isinstance(source_indices, list):
                value["source_indices"] = [aliases.get(token, token) for token in source_indices]
            for child in value.values():
                replace_tokens(child)
        elif isinstance(value, list):
            for child in value:
                replace_tokens(child)

    replace_tokens(aliased_output)
    return resolve_compact_token_evidence(
        aliased_output,
        alias_plan,
        fact_max_units=fact_max_units,
        global_max_units=global_max_units,
        enforce_qa_single_owner=False,
        separate_display_excerpt=separate_display_excerpt,
    )


def _token_rows(plan: Mapping[str, Any]) -> tuple[
    dict[str, dict[str, Any]], dict[tuple[int, int], set[str]], set[str]
]:
    """Index the immutable prompt tokens and their topic/global permissions."""

    rows_by_token: dict[str, dict[str, Any]] = {}
    topic_tokens: dict[tuple[int, int], set[str]] = {}
    global_rows: dict[float, dict[str, Any]] = {}
    for chapter_index, chapter in enumerate(plan.get("outline", [])):
        for topic_index, topic in enumerate(chapter.get("topics", [])):
            allowed: set[str] = set()
            for row in topic.get("source_window", []):
                token = row.get("source_index")
                if not isinstance(token, str) or not token.strip():
                    raise ValueError("Token evidence requires a nonempty source token")
                if token in rows_by_token:
                    previous = rows_by_token[token]
                    if (
                        previous.get("start_seconds") != row.get("start_seconds")
                        or previous.get("text") != row.get("text")
                    ):
                        raise ValueError("Source token has conflicting evidence rows")
                else:
                    rows_by_token[token] = row
                allowed.add(token)
                time = row.get("start_seconds")
                if (
                    time in global_rows
                    and global_rows[time].get("text") != row.get("text")
                    and "_source_segment_ids" not in row
                    and "_source_segment_ids" not in global_rows[time]
                ):
                    raise ValueError("Evidence timeline has conflicting source fragments")
                global_rows.setdefault(time, row)
            topic_tokens[(chapter_index, topic_index)] = allowed
    global_tokens = {
        str(row["source_index"])
        for row in global_rows.values()
        if isinstance(row.get("source_index"), str)
    }
    return rows_by_token, topic_tokens, global_tokens


def _resolve_source_tokens(
    values: Any,
    allowed: set[str],
    rows_by_token: Mapping[str, Mapping[str, Any]],
    *,
    field: str,
    maximum: int = 12,
) -> list[dict[str, Any]]:
    if (
        not isinstance(values, list)
        or not 1 <= len(values) <= maximum
        or any(not isinstance(value, str) or not value.strip() for value in values)
        or len(set(values)) != len(values)
    ):
        raise ValueError(f"{field} must contain 1-{maximum} unique source tokens")
    if any(value not in allowed for value in values):
        raise ValueError(f"{field} cites a source outside its permitted token window")
    try:
        return [dict(rows_by_token[value]) for value in values]
    except KeyError as exc:
        raise ValueError(f"{field} cites an unknown source token") from exc


def _canonical_quote(rows: list[Mapping[str, Any]], *, field: str) -> str:
    quote = " ".join(str(row["text"]).strip() for row in rows).strip()
    nonspace_length = len("".join(quote.split()))
    if not 12 <= nonspace_length <= 800:
        raise ValueError(f"{field} resolves to a quote outside the 12 to 800 character limit")
    return quote


def resolve_token_evidence(
    output: Mapping[str, Any],
    plan: Mapping[str, Any],
    *,
    fact_max_tokens: int = 12,
    global_max_tokens: int = 12,
) -> dict[str, Any]:
    """Convert model-selected opaque tokens into the existing canonical evidence shape."""

    if type(fact_max_tokens) is not int or not 1 <= fact_max_tokens <= 12:
        raise ValueError("Fact source token bound must be an integer from 1 to 12")
    if type(global_max_tokens) is not int or not 1 <= global_max_tokens <= 12:
        raise ValueError("Global source token bound must be an integer from 1 to 12")

    resolved = deepcopy(dict(output))
    chapters = chapter_nodes(resolved["mindmap"])
    expected_chapters = plan.get("outline")
    if not isinstance(expected_chapters, list) or len(chapters) != len(expected_chapters):
        raise ValueError("Token expansion changed the chapter count")
    rows_by_token, topic_tokens, global_tokens = _token_rows(plan)

    for chapter_index, ((_, actual_chapter), expected_chapter) in enumerate(
        zip(chapters, expected_chapters, strict=True)
    ):
        topics = actual_chapter.get("children", [])
        expected_topics = expected_chapter.get("topics", [])
        if not isinstance(topics, list) or len(topics) != len(expected_topics):
            raise ValueError("Token expansion changed the topic count")
        for topic_index, topic in enumerate(topics):
            facts = topic.get("children", []) if isinstance(topic, dict) else []
            if not isinstance(facts, list) or not facts:
                raise ValueError("Token topics must contain fact leaves")
            allowed = topic_tokens[(chapter_index, topic_index)]
            for fact_index, fact in enumerate(facts):
                if not isinstance(fact, dict):
                    raise ValueError("Token facts must be objects")
                if any(
                    key in fact
                    for key in ("source_quote", "source_segment_id", "source_segment_ids")
                ):
                    raise ValueError("Token facts cannot contain model-authored source fields")
                rows = _resolve_source_tokens(
                    fact.get("source_indices"),
                    allowed,
                    rows_by_token,
                    field=f"fact {chapter_index}/{topic_index}/{fact_index}",
                    maximum=fact_max_tokens,
                )
                fact["source_quote"] = _canonical_quote(
                    rows, field=f"fact {chapter_index}/{topic_index}/{fact_index}"
                )

    for field in ("keywords", "qa", "highlights"):
        for index, item in enumerate(resolved.get(field, [])):
            if not isinstance(item, dict):
                raise ValueError(f"{field} items must be objects")
            if any(
                key in item for key in ("source_quote", "source_segment_id", "source_segment_ids")
            ):
                raise ValueError(f"{field} items cannot contain model-authored source fields")
            rows = _resolve_source_tokens(
                item.get("source_indices"),
                global_tokens,
                rows_by_token,
                field=f"{field}[{index}]",
                maximum=global_max_tokens,
            )
            item["source_quote"] = _canonical_quote(rows, field=f"{field}[{index}]")
            item["start_seconds"] = rows[0]["start_seconds"]
            item.pop("source_indices", None)
            if field == "highlights":
                text = item.get("text")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("Highlight text must be nonempty")
                item["rewrite_kind"] = (
                    "exact"
                    if "".join(text.split()) == "".join(item["source_quote"].split())
                    else "light_edit"
                )
    return resolved


def resolve_quote_evidence(output: Mapping[str, Any], plan: Mapping[str, Any]) -> dict[str, Any]:
    """Return exact tokens for the existing strict resolver, never guessed IDs."""
    resolved = deepcopy(dict(output))
    chapters = chapter_nodes(resolved["mindmap"])
    if len(chapters) != len(plan["outline"]):
        raise ValueError("Quote expansion changed the chapter count")
    all_rows: dict[float, dict[str, Any]] = {}
    for (_, actual), expected in zip(chapters, plan["outline"], strict=True):
        topics = actual.get("children", [])
        if len(topics) != len(expected["topics"]):
            raise ValueError("Quote expansion changed the topic count")
        for topic, source in zip(topics, expected["topics"], strict=True):
            rows = source["source_window"]
            for row in rows:
                time = row["start_seconds"]
                if time in all_rows and all_rows[time]["text"] != row["text"]:
                    raise ValueError("Evidence timeline has conflicting source fragments")
                all_rows[time] = row
            for fact in topic.get("children", []):
                if not isinstance(fact, dict) or any(
                    key in fact
                    for key in ("source_indices", "source_segment_ids", "source_segment_id")
                ):
                    raise ValueError(
                        "Quote facts must use exact source_quote, not model source IDs"
                    )
                matched = match_quote(fact.get("source_quote"), rows)
                fact["source_indices"] = [row["source_index"] for row in matched]
    timeline = [all_rows[time] for time in sorted(all_rows)]
    for field in ("keywords", "qa", "highlights"):
        for item in resolved.get(field, []):
            if not isinstance(item, dict):
                raise ValueError(f"{field} items must carry evidence")
            matched = match_quote(item.get("source_quote"), timeline)
            item["start_seconds"] = matched[0]["start_seconds"]
            if field == "highlights":
                text = item.get("text")
                if not isinstance(text, str) or not text.strip():
                    raise ValueError("Highlight text must be nonempty")
                item["rewrite_kind"] = (
                    "exact"
                    if "".join(text.split()) == "".join(item["source_quote"].split())
                    else "light_edit"
                )
    return resolved
