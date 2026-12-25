"""Opt-in knowledge planning experiment behind the existing audited-run port."""

import json
import re
from collections.abc import Callable, Mapping
from copy import deepcopy
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import (
    chapter_nodes,
    indexed_source_catalog,
    is_boundary_candidate,
    validate_compact_source_segment_refs,
    validate_source_segment_ids,
)
from podcast_news_lab.episodes.knowledge_claim_safety import validate_claim_safety
from podcast_news_lab.episodes.knowledge_experiment_versions import select_experiment_versions
from podcast_news_lab.episodes.knowledge_outline_validation import (
    validate_content_outline as validate_content_outline,
)
from podcast_news_lab.episodes.knowledge_outline_validation import (
    validate_editorial_indexed_source_content_outline,
    validate_editorial_indexed_source_content_outline_v16,
    validate_editorial_indexed_source_content_outline_v17,
)
from podcast_news_lab.episodes.knowledge_outline_validation import (
    validate_indexed_source_content_outline as validate_indexed_source_content_outline,
)
from podcast_news_lab.episodes.knowledge_outline_validation import (
    validate_plan as validate_plan,
)
from podcast_news_lab.episodes.knowledge_outline_validation import (
    validate_source_content_outline as validate_source_content_outline,
)
from podcast_news_lab.episodes.knowledge_quote_evidence import (
    compact_token_evidence_payload,
    deterministic_token_evidence_payload,
    quote_expansion_payload,
    resolve_compact_token_evidence,
    resolve_deterministic_token_evidence,
    resolve_quote_evidence,
    resolve_token_evidence,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _compact_evidence_expansion_plan as _compact_evidence_expansion_plan,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _deterministic_evidence_expansion_plan as _deterministic_evidence_expansion_plan,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _indexed_expansion_plan as _indexed_expansion_plan,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    _resolve_indexed_facts as _resolve_indexed_facts,
)
from podcast_news_lab.episodes.knowledge_source_windows import (
    check_expansion_prompt_size,
)
from podcast_news_lab.episodes.knowledge_topic_ledger import build_topic_coverage_ledger
from podcast_news_lab.prompt_registry import episode_knowledge_language_instructions, get_prompt


def _assemble_source_locked_output(
    output: Mapping[str, Any], plan: Mapping[str, Any], *, require_indices: bool = False
) -> dict[str, Any]:
    """Attach model-authored facts to the already locked outline."""

    expected_outline = plan.get("outline")
    mindmap = output.get("mindmap")
    if not isinstance(expected_outline, list) or not isinstance(mindmap, Mapping):
        raise ValueError("Source-locked expansion must return an outline and mindmap")
    try:
        actual_chapters = chapter_nodes(mindmap)
    except (TypeError, ValueError, KeyError) as exc:
        raise ValueError("Source-locked expansion returned an invalid chapter tree") from exc
    if len(actual_chapters) != len(expected_outline):
        raise ValueError("Source-locked expansion changed the chapter count")

    chapters: list[dict[str, Any]] = []
    for chapter_index, (expected, (_group, actual)) in enumerate(
        zip(expected_outline, actual_chapters, strict=True)
    ):
        if require_indices and (
            type(actual.get("chapter_index")) is not int
            or actual.get("chapter_index") != chapter_index
        ):
            raise ValueError("Source-locked expansion returned an unexpected chapter index")
        expected_topics = expected.get("topics")
        actual_topics = actual.get("children") if isinstance(actual, Mapping) else None
        if not isinstance(expected_topics, list) or not isinstance(actual_topics, list):
            raise ValueError("Source-locked expansion must return every topic block")
        if len(actual_topics) != len(expected_topics):
            raise ValueError("Source-locked expansion changed a topic count")
        topic_nodes: list[dict[str, Any]] = []
        for topic_index, (expected_topic, actual_topic) in enumerate(
            zip(expected_topics, actual_topics, strict=True)
        ):
            if not isinstance(expected_topic, Mapping) or not isinstance(actual_topic, Mapping):
                raise ValueError("Source-locked expansion topic blocks must be objects")
            if require_indices and (
                type(actual_topic.get("topic_index")) is not int
                or actual_topic.get("topic_index") != topic_index
            ):
                raise ValueError("Source-locked expansion returned an unexpected topic index")
            facts = actual_topic.get("children")
            if not isinstance(facts, list) or not facts:
                raise ValueError("Source-locked topics must contain fact leaves")
            topic = deepcopy(dict(actual_topic))
            topic.pop("title", None)
            topic.pop("topic_index", None)
            topic.pop("source_segment_id", None)
            topic["name"] = expected_topic["title"]
            topic["source_segment_ids"] = list(expected_topic["source_segment_ids"])
            topic.pop("source_segment_range", None)
            if expected_topic.get("source_segment_range") is not None:
                topic["source_segment_range"] = deepcopy(
                    expected_topic["source_segment_range"]
                )
            topic["children"] = facts
            topic_nodes.append(topic)
        chapter = deepcopy(dict(actual))
        chapter.pop("chapter_index", None)
        chapter["kind"] = "chapter"
        chapter["name"] = expected["title"]
        chapter["timestamp"] = expected["start_seconds"]
        chapter["source_segment_id"] = expected["source_segment_id"]
        chapter["boundary_evidence"] = expected["boundary_evidence"]
        chapter["children"] = topic_nodes
        chapters.append(chapter)

    groups = [item.get("group") for item in expected_outline]
    if any(group is not None for group in groups):
        if any(group is None for group in groups):
            raise ValueError("Source-locked outline mixes grouped and ungrouped chapters")
        roots: list[dict[str, Any]] = []
        for group in dict.fromkeys(groups):
            grouped_chapters = [
                chapter
                for chapter, value in zip(chapters, groups, strict=True)
                if value == group
            ]
            roots.append(
                {
                    "kind": "group",
                    "name": group,
                    "timestamp": grouped_chapters[0]["timestamp"],
                    "children": grouped_chapters,
                }
            )
    else:
        roots = chapters
    assembled = deepcopy(dict(output))
    assembled["outline"] = []
    for expected in expected_outline:
        outline_entry = deepcopy(dict(expected))
        outline_entry.pop("chapter_index", None)
        for internal_field in ("chapter_role", "boundary_basis", "boundary_reason"):
            outline_entry.pop(internal_field, None)
        for topic in outline_entry.get("topics", []):
            if isinstance(topic, dict):
                topic.pop("topic_index", None)
                topic.pop("topic_boundary_segment_id", None)
                topic.pop("support_source_segment_range", None)
        assembled["outline"].append(outline_entry)
    assembled_mindmap = deepcopy(dict(mindmap))
    assembled_mindmap["children"] = roots
    assembled["mindmap"] = assembled_mindmap
    return assembled


def _review_plan_payload(
    plan: Mapping[str, Any], source_anchors: list[dict[str, Any]]
) -> dict[str, Any]:
    """Project a normalized plan back to the model-visible, ID-free schema."""

    catalog_ids = [
        str(anchor.get("segment_id", anchor.get("id")))
        for anchor in source_anchors
        if anchor.get("segment_id", anchor.get("id")) is not None
        and is_boundary_candidate(anchor)
    ]
    positions = {segment_id: index for index, segment_id in enumerate(catalog_ids)}
    projected: list[dict[str, Any]] = []
    for chapter in plan.get("outline", []):
        chapter_id = str(chapter.get("source_segment_id") or "")
        if chapter_id not in positions:
            raise ValueError("Cannot project planner review without a catalog chapter boundary")
        topics: list[dict[str, Any]] = []
        for topic in chapter.get("topics", []):
            ranges = (
                topic.get("support_source_segment_range")
                or topic.get("source_segment_range")
                or {}
            )
            start_id = str(ranges.get("start_segment_id") or topic.get("source_segment_id") or "")
            end_id = str(ranges.get("end_segment_id") or start_id)
            if start_id not in positions or end_id not in positions:
                raise ValueError("Cannot project planner review without a catalog topic range")
            topics.append({
                "title": topic.get("title"),
                "focus": topic.get("focus"),
                "source_index": positions[start_id],
                "support_source_range": {
                    "start_source_index": positions[start_id],
                    "end_source_index": positions[end_id],
                },
            })
        projected.append({
            "title": chapter.get("title"),
            "preview": chapter.get("preview"),
            "source_index": positions[chapter_id],
            "topics": topics,
            **{
                key: chapter[key]
                for key in ("chapter_role", "boundary_basis", "boundary_reason", "group")
                if chapter.get(key) is not None
            },
        })
    return {"outline": projected}


def _normalize_compact_fact_source_refs(
    fact: Mapping[str, Any],
    source_anchors: list[dict[str, Any]],
    allowed_ids: set[str],
    *,
    field: str,
) -> dict[str, Any]:
    """Normalize a fact's compact provenance without expanding its stored shape."""

    if not isinstance(fact, dict):
        raise ValueError("Source-locked facts must be leaf objects")
    if not isinstance(fact.get("name"), str) or not fact["name"].strip():
        raise ValueError("Source-locked facts must be leaf objects")
    if "children" in fact:
        raise ValueError("Source-locked facts must be leaf objects")
    has_plural_ids = "source_segment_ids" in fact
    has_singular_id = "source_segment_id" in fact
    if has_plural_ids and has_singular_id:
        raise ValueError(f"{field} cannot contain both singular and plural source IDs")
    ids, segment_range, expanded = validate_compact_source_segment_refs(
        fact.get("source_segment_ids") if has_plural_ids else None,
        fact.get("source_segment_range"),
        source_anchors,
        field=f"{field} source_segment_ids",
        singular_value=fact.get("source_segment_id") if has_singular_id else None,
    )
    if not set(expanded).issubset(allowed_ids):
        raise ValueError("Fact cites a source outside its locked topic")
    normalized = deepcopy(dict(fact))
    normalized.pop("source_segment_id", None)
    normalized["source_segment_ids"] = ids
    normalized.pop("source_segment_range", None)
    if segment_range is not None:
        normalized["source_segment_range"] = segment_range
    return normalized


class PlannedKnowledgeGeneration:
    def __init__(
        self,
        run_ai: Callable[..., dict[str, Any]],
        transcript: str,
        *,
        outline_first: bool = False,
        source_evidence: bool = False,
        source_evidence_v2: bool = False,
        source_evidence_v3: bool = False,
        source_evidence_v4: bool = False,
        source_evidence_v5: bool = False,
        source_evidence_v6: bool = False,
        source_evidence_v7: bool = False,
        compact_references: bool = False,
        source_evidence_v8: bool = False,
        source_evidence_v9: bool = False,
        source_evidence_v10: bool = False,
        source_evidence_v11: bool = False,
        source_evidence_v12: bool = False,
        source_evidence_v13: bool = False,
        source_evidence_v14: bool = False,
        source_evidence_v15: bool = False,
        complete_source_segments: list[dict[str, Any]] | None = None,
        output_design: bool = False,
        output_token_evidence: bool = False,
        output_token_evidence_v2: bool = False,
        output_token_evidence_v3: bool = False,
        output_token_evidence_v4: bool = False,
        output_token_evidence_v5: bool = False,
        output_token_evidence_v6: bool = False,
        output_token_evidence_v7: bool = False,
        source_bounded_evidence: bool = False,
        evidence_excerpts: bool = False,
        editorial_plan_v14: bool = False,
        editorial_plan_v15: bool = False,
        editorial_plan_v16: bool = False,
        editorial_plan_v17: bool = False,
        editorial_plan_v18: bool = False,
        editorial_plan_v19: bool = False,
        editorial_plan_v20: bool = False,
        editorial_plan_v23: bool = False,
        editorial_plan_v24: bool = False,
        editorial_plan_v25: bool = False,
        editorial_plan_v26: bool = False,
        editorial_fact_density_v1: bool = False,
        editorial_fact_density_v2: bool = False,
        editorial_field_coverage_v1: bool = False,
        ledger_aware_render_v1: bool = False,
        independent_story_selection: bool = False,
        topic_ledger: bool = False,
        planner_coverage_review: bool = False,
        claim_grounding: bool = False,
        evidence_budget_v1: bool = False,
        evidence_budget_v2: bool = False,
    ) -> None:
        self.run_ai = run_ai
        self.transcript = transcript
        if source_bounded_evidence and not output_token_evidence_v7:
            raise ValueError("Source-bounded evidence requires token evidence v7")
        self.source_bounded_evidence = source_bounded_evidence
        if evidence_excerpts and not source_bounded_evidence:
            raise ValueError("Evidence excerpts require source-bounded evidence")
        self.evidence_excerpts = evidence_excerpts
        self.editorial_plan_v23 = editorial_plan_v23
        self.editorial_plan_v24 = editorial_plan_v24
        self.editorial_plan_v25 = editorial_plan_v25
        self.editorial_plan_v26 = editorial_plan_v26
        self.editorial_fact_density_v1 = editorial_fact_density_v1
        self.editorial_fact_density_v2 = editorial_fact_density_v2
        self.editorial_field_coverage_v1 = editorial_field_coverage_v1
        self.ledger_aware_render_v1 = ledger_aware_render_v1
        self.independent_story_selection = independent_story_selection
        self.topic_ledger = topic_ledger
        self.planner_coverage_review = planner_coverage_review
        self.claim_grounding = claim_grounding
        if evidence_budget_v1 and not output_token_evidence_v5:
            raise ValueError("Visible evidence budget requires token evidence v5")
        if evidence_budget_v2 and not output_token_evidence_v6:
            raise ValueError("Visible evidence budget v2 requires token evidence v6")
        if editorial_plan_v17 and not output_token_evidence_v6:
            raise ValueError("Editorial planner v17 requires token evidence v6")
        if editorial_plan_v18 and not output_token_evidence_v6:
            raise ValueError("Editorial planner v18 requires token evidence v6")
        if editorial_plan_v19 and not output_token_evidence_v6:
            raise ValueError("Editorial planner v19 requires token evidence v6")
        if editorial_plan_v20 and not (output_token_evidence_v6 or output_token_evidence_v7):
            raise ValueError("Editorial planner v20 requires token evidence v6")
        self.evidence_budget_v1 = evidence_budget_v1
        self.evidence_budget_v2 = evidence_budget_v2
        if complete_source_segments is not None and not source_evidence_v15:
            raise ValueError("Complete source text requires the namespaced source-token candidate")
        self.complete_source_segments = complete_source_segments
        if output_design and complete_source_segments is None:
            raise ValueError("Output design requires complete source text")
        if (
            output_token_evidence
            or output_token_evidence_v2
            or output_token_evidence_v3
            or output_token_evidence_v4
            or output_token_evidence_v5
            or output_token_evidence_v6
            or output_token_evidence_v7
        ) and not source_evidence_v15:
            raise ValueError("Token evidence requires the namespaced source-token candidate")
        if (
            output_token_evidence
            or output_token_evidence_v2
            or output_token_evidence_v3
            or output_token_evidence_v4
            or output_token_evidence_v5
            or output_token_evidence_v6
            or output_token_evidence_v7
        ) and complete_source_segments is None:
            raise ValueError("Token evidence requires complete source text")
        if sum(
            bool(value)
            for value in (
                output_token_evidence_v2,
                output_token_evidence_v3,
                output_token_evidence_v4,
                output_token_evidence_v5,
                output_token_evidence_v6,
                output_token_evidence_v7,
            )
        ) > 1:
            raise ValueError("Token evidence candidates cannot be combined")
        if output_design and (
            output_token_evidence
            or output_token_evidence_v2
            or output_token_evidence_v3
            or output_token_evidence_v4
            or output_token_evidence_v5
            or output_token_evidence_v6
            or output_token_evidence_v7
        ):
            raise ValueError("Token evidence cannot be combined with quote evidence")
        if (
            output_token_evidence
            or output_token_evidence_v2
            or output_token_evidence_v3
            or output_token_evidence_v4
            or output_token_evidence_v5
            or output_token_evidence_v6
            or output_token_evidence_v7
        ):
            source_evidence_v10 = True
            source_evidence_v13 = True
        self.output_design = output_design
        self.output_token_evidence = (
            output_token_evidence
            or output_token_evidence_v2
            or output_token_evidence_v3
            or output_token_evidence_v4
            or output_token_evidence_v5
            or output_token_evidence_v6
            or output_token_evidence_v7
        )
        self.output_token_evidence_v2 = output_token_evidence_v2
        self.output_token_evidence_v3 = output_token_evidence_v3
        self.output_token_evidence_v4 = output_token_evidence_v4
        self.output_token_evidence_v5 = output_token_evidence_v5
        self.output_token_evidence_v6 = output_token_evidence_v6
        self.output_token_evidence_v7 = output_token_evidence_v7
        if (
            sum(
                bool(value)
                for value in (
                    editorial_plan_v14,
                    editorial_plan_v15,
                    editorial_plan_v16,
                    editorial_plan_v17,
                    editorial_plan_v18,
                    editorial_plan_v19,
                    editorial_plan_v20,
                    editorial_plan_v23,
                    editorial_plan_v24,
                    editorial_plan_v25,
                    editorial_plan_v26,
                )
            )
            > 1
        ):
            raise ValueError("Editorial planner candidates cannot be combined")
        has_explicit_editorial_plan = any(
            (
                editorial_plan_v14,
                editorial_plan_v15,
                editorial_plan_v16,
                editorial_plan_v17,
                editorial_plan_v18,
                editorial_plan_v19,
                editorial_plan_v20,
                evidence_excerpts,
            )
        )
        self.editorial_plan_v20 = editorial_plan_v20
        self.evidence_excerpts = evidence_excerpts
        self.editorial_plan_v19 = editorial_plan_v19
        self.editorial_plan_v18 = editorial_plan_v18
        self.editorial_plan_v17 = (
            editorial_plan_v17
            or editorial_plan_v18
            or editorial_plan_v19
            or editorial_plan_v20
            or evidence_excerpts
            or (
                (output_token_evidence_v6 or output_token_evidence_v7)
                and not has_explicit_editorial_plan
            )
        )
        self.editorial_plan_v16 = editorial_plan_v16
        self.editorial_plan_v15 = editorial_plan_v15
        self.editorial_plan_v14 = editorial_plan_v14 or (
            output_token_evidence_v5 and not has_explicit_editorial_plan
        )
        if source_evidence_v15:
            source_evidence_v14 = True
        if source_evidence_v14:
            source_evidence_v13 = True
        if source_evidence_v13:
            source_evidence_v12 = True
        if source_evidence_v12:
            source_evidence_v11 = True
        if source_evidence_v11:
            source_evidence_v10 = True
        if source_evidence_v9:
            # v9 is the ordered-boundary successor of the compact-source
            # candidate; make the dependency ladder explicit for callers.
            outline_first = True
            source_evidence = True
            source_evidence_v2 = True
            source_evidence_v3 = True
            source_evidence_v4 = True
            source_evidence_v5 = True
            source_evidence_v6 = True
            source_evidence_v7 = True
            source_evidence_v8 = True
        if source_evidence_v10:
            # v10 is a fresh indexed protocol, but it still uses the common
            # source-locked identity checks after server-side resolution.
            outline_first = True
            source_evidence = True
        if (
            editorial_plan_v15
            or editorial_plan_v16
            or editorial_plan_v17
            or editorial_plan_v18
            or editorial_plan_v19
            or editorial_plan_v20
        ) and not source_evidence_v10:
            raise ValueError("Editorial planner v15/v16/v17 requires the indexed source protocol")
        self.outline_first = outline_first
        if source_evidence and not outline_first:
            raise ValueError("Source evidence requires the visible outline-first candidate")
        if source_evidence_v2 and not source_evidence:
            raise ValueError("Source evidence v2 requires the source-evidence candidate")
        if source_evidence_v3 and not source_evidence:
            raise ValueError("Source evidence v3 requires the source-evidence candidate")
        if source_evidence_v4 and not source_evidence_v3:
            raise ValueError("Source evidence v4 requires the schema-explicit candidate")
        if source_evidence_v5 and not source_evidence_v4:
            raise ValueError("Source evidence v5 requires the topic-split candidate")
        if source_evidence_v6 and not source_evidence_v5:
            raise ValueError("Source evidence v6 requires the atomic-unit candidate")
        if source_evidence_v7 and not source_evidence_v6:
            raise ValueError("Source evidence v7 requires the source-catalog candidate")
        if compact_references and not source_evidence_v8:
            raise ValueError("Compact source references require the v8 candidate")
        if source_evidence_v8 and not source_evidence_v7:
            raise ValueError("Source evidence v8 requires the deterministic-assembly candidate")
        self.source_evidence = source_evidence
        self.source_evidence_v2 = source_evidence_v2
        self.source_evidence_v3 = source_evidence_v3
        self.source_evidence_v4 = source_evidence_v4
        self.source_evidence_v5 = source_evidence_v5
        self.source_evidence_v6 = source_evidence_v6
        self.source_evidence_v7 = source_evidence_v7
        self.compact_references = compact_references or source_evidence_v8
        self.source_evidence_v8 = source_evidence_v8
        self.source_evidence_v9 = source_evidence_v9
        self.source_evidence_v10 = source_evidence_v10
        self.source_evidence_v11 = source_evidence_v11
        self.source_evidence_v12 = source_evidence_v12
        self.source_evidence_v13 = source_evidence_v13
        self.source_evidence_v14 = source_evidence_v14
        self.source_evidence_v15 = source_evidence_v15

    def __call__(self, **kwargs: Any) -> dict[str, Any]:
        if kwargs["task"] != "knowledge" or kwargs.get("audit_task"):
            raise ValueError("Planning experiment currently supports only the full-input path")
        meta = kwargs["citations"][0]
        anchors = [
            item
            for key in ("heading_timestamps", "transcript_anchors")
            for item in meta.get(key, [])
            if item.get("start_seconds") is not None
        ]
        source_anchors = [
            item
            for item in meta.get("transcript_anchors", [])
            if item.get("segment_id") is not None and item.get("start_seconds") is not None
        ]
        language = episode_knowledge_language_instructions(meta["transcript_language"])
        plan_version, knowledge_version = select_experiment_versions(vars(self))
        planning_meta = dict(meta)
        if self.source_evidence_v10:
            planning_meta.pop("transcript_anchors", None)
            planning_meta["source_catalog"] = indexed_source_catalog(source_anchors)
        elif not self.source_evidence_v6:
            # Keep the historical planning shape for earlier candidates. The
            # source-catalog candidate already carries every fragment in
            # transcript_anchors; repeating it under planning_anchors can
            # push long-episode requests unnecessarily close to context limits.
            planning_meta["planning_anchors"] = [
                {"index": index, **item} for index, item in enumerate(anchors)
            ]
        prompt = get_prompt("episode.knowledge.plan", plan_version).render(
            language_instructions=language,
            source_meta_json=json.dumps(planning_meta, ensure_ascii=False),
            transcript=self.transcript,
        )
        if self.source_evidence and not source_anchors:
            raise ValueError("Source evidence candidate requires transcript anchors")
        if self.source_evidence_v10:
            def plan_validator(
                output: dict[str, Any], _anchors: list[dict[str, Any]]
            ) -> dict[str, Any]:
                return (
                    validate_editorial_indexed_source_content_outline_v17(
                        output, source_anchors
                    )
                    if (
                        self.evidence_excerpts
                        or self.editorial_plan_v20
                        or self.editorial_plan_v19
                        or self.editorial_plan_v18
                        or self.editorial_plan_v17
                    )
                    else validate_editorial_indexed_source_content_outline_v16(
                        output, source_anchors
                    )
                    if self.editorial_plan_v16
                    else validate_editorial_indexed_source_content_outline(
                        output, source_anchors
                    )
                    if self.editorial_plan_v15
                    else validate_indexed_source_content_outline(output, source_anchors)
                )
        elif self.source_evidence_v8:
            def plan_validator(
                output: dict[str, Any], _anchors: list[dict[str, Any]]
            ) -> dict[str, Any]:
                return validate_source_content_outline(
                    output,
                    source_anchors,
                    derive_boundary_evidence=True,
                    compact_references=self.compact_references,
                    ordered_topic_boundaries=self.source_evidence_v9,
                )
        elif self.source_evidence_v7:
            def plan_validator(
                output: dict[str, Any], _anchors: list[dict[str, Any]]
            ) -> dict[str, Any]:
                return validate_source_content_outline(
                    output, source_anchors, derive_boundary_evidence=True
                )
        elif self.source_evidence:
            def plan_validator(
                output: dict[str, Any], _anchors: list[dict[str, Any]]
            ) -> dict[str, Any]:
                return validate_source_content_outline(output, source_anchors)
        elif self.outline_first:
            plan_validator = validate_content_outline
        else:
            plan_validator = validate_plan
        plan_request = {
            "task": "knowledge.plan",
            "episode_id": kwargs["episode_id"],
            "provider_id": kwargs["provider_id"],
            "system": prompt.system,
            "user": prompt.user,
            "json_output": True,
            "provider_json_format": True,
            "citations": [meta],
            "prompt_version": prompt.version,
            "output_validator": lambda output: plan_validator(output, anchors),
        }
        try:
            plan_run = self.run_ai(**plan_request)
        except ValueError as exc:
            # Boundary failures are planner-local. Give the model one audited
            # correction opportunity before abandoning the whole generation;
            # expansion and evidence stages are not repeated here.
            if not self.source_evidence_v10:
                raise
            plan_run = self.run_ai(
                **{
                    **plan_request,
                    "user": (
                        f"{prompt.user}\n\n"
                        "【章节边界校验反馈】上一份章节规划未通过严格来源边界校验：\n"
                        f"{exc}\n"
                        "请只修正发生冲突的章节或主题支持范围，确保每个范围完全位于所属章节内，"
                        "不要删除已有主题，不要跨越下一个章节，也不要改变 JSON 结构。"
                    ),
                }
            )
        plan = plan_run["output"]
        if self.planner_coverage_review:
            review_prompt = get_prompt("episode.knowledge.plan.review").render(
                language_instructions=language,
                source_meta_json=json.dumps(planning_meta, ensure_ascii=False),
                source_catalog_json=json.dumps(
                    planning_meta.get("source_catalog", source_anchors), ensure_ascii=False
                ),
                review_plan_json=json.dumps(
                    _review_plan_payload(plan, source_anchors)
                    if self.source_evidence_v10
                    else plan,
                    ensure_ascii=False,
                ),
                transcript=self.transcript,
            )
            reviewed = self.run_ai(
                task="knowledge.plan.review",
                system=review_prompt.system,
                user=review_prompt.user,
                episode_id=kwargs["episode_id"],
                provider_id=kwargs["provider_id"],
                citations=[
                    {
                        **meta,
                        "stage": "knowledge.plan.review",
                        "planner_initial_run_id": plan_run.get("run_id"),
                    }
                ],
                json_output=True,
                provider_json_format=True,
                prompt_version=review_prompt.version,
                output_validator=lambda output: plan_validator(output, anchors),
            )
            plan_run = reviewed
            plan = reviewed["output"]
        if self.source_evidence_v13:
            prompt_meta = {
                key: meta[key]
                for key in (
                    "episode_id",
                    "title",
                    "podcast",
                    "podcast_author",
                    "transcript_language",
                    "duration_seconds",
                    "knowledge_scope",
                )
                if key in meta
            }
        else:
            prompt_meta = dict(meta)
        if (
            self.output_token_evidence_v6
            or self.output_token_evidence_v7
            or self.output_token_evidence_v5
            or self.output_token_evidence_v4
        ):
            expansion_plan = _deterministic_evidence_expansion_plan(
                plan,
                source_anchors,
                complete_segments=self.complete_source_segments,
                explicit_support_ranges=self.editorial_plan_v17,
                complete_global_evidence=self.evidence_excerpts,
            )
        elif self.output_token_evidence_v3:
            expansion_plan = _compact_evidence_expansion_plan(
                plan,
                source_anchors,
                complete_segments=self.complete_source_segments,
            )
        elif self.source_evidence_v10 and not self.source_evidence_v13:
            prompt_meta.pop("transcript_anchors", None)
            expansion_plan = _indexed_expansion_plan(
                plan,
                source_anchors,
                global_window_indices=self.source_evidence_v13,
            )
        elif self.source_evidence_v10:
            expansion_plan = _indexed_expansion_plan(
                plan,
                source_anchors,
                global_window_indices=True,
                namespaced_source_tokens=self.source_evidence_v15,
                complete_segments=self.complete_source_segments,
                grouped_source_tokens=self.output_token_evidence_v2,
            )
        else:
            expansion_plan = plan
        coverage_ledger = (
            build_topic_coverage_ledger(expansion_plan, source_anchors)
            if self.topic_ledger
            else None
        )
        expansion_prompt = get_prompt("episode.knowledge", knowledge_version)
        if (
            self.output_token_evidence_v6
            or self.output_token_evidence_v7
            or self.output_token_evidence_v5
            or self.output_token_evidence_v4
        ):
            chapter_plan_payload = deterministic_token_evidence_payload(
                expansion_plan,
                include_quote_budget=(
                    self.evidence_budget_v1 or self.evidence_budget_v2
                    or self.source_bounded_evidence
                ),
                source_bounded_evidence=self.source_bounded_evidence,
                separate_display_excerpt=self.evidence_excerpts,
            )
        elif self.output_token_evidence_v3:
            chapter_plan_payload = compact_token_evidence_payload(expansion_plan)
        else:
            chapter_plan_payload = (
                quote_expansion_payload(
                    expansion_plan,
                    include_source_tokens=self.output_token_evidence,
                    include_allowed_source_indices=self.output_token_evidence_v2,
                    bounded_source_text=self.output_token_evidence_v2,
                )
                if self.output_design or self.output_token_evidence
                else expansion_plan
            )
        if isinstance(chapter_plan_payload, dict) and coverage_ledger is not None:
            chapter_plan_payload = {
                **chapter_plan_payload,
                "topic_coverage_ledger": coverage_ledger,
            }
        expansion_values = {
            "language_instructions": language,
            "source_meta_json": json.dumps(prompt_meta, ensure_ascii=False),
            "chapter_plan_json": json.dumps(
                chapter_plan_payload,
                ensure_ascii=False,
            ),
        }
        if "{transcript}" in expansion_prompt.user_template:
            expansion_values["transcript"] = self.transcript
        prompt = expansion_prompt.render(**expansion_values)
        if self.complete_source_segments is not None:
            check_expansion_prompt_size(
                prompt.system,
                prompt.user,
                maximum=800_000 if self.evidence_excerpts else 300_000,
            )
        original_validator = kwargs["output_validator"]

        def validate(output: dict[str, Any]) -> dict[str, Any]:
            if (
                self.output_token_evidence_v6
                or self.output_token_evidence_v7
                or self.output_token_evidence_v5
                or self.output_token_evidence_v4
            ):
                output = resolve_deterministic_token_evidence(
                    output,
                    expansion_plan,
                    fact_max_units=None if self.source_bounded_evidence else 4,
                    global_max_units=None if self.source_bounded_evidence else 6
                    if (self.output_token_evidence_v7 or self.output_token_evidence_v6
                        or self.output_token_evidence_v5)
                    else 4,
                    separate_display_excerpt=self.evidence_excerpts,
                )
            elif self.output_token_evidence_v3:
                output = resolve_compact_token_evidence(output, expansion_plan)
            elif self.output_token_evidence:
                output = resolve_token_evidence(
                    output,
                    expansion_plan,
                    fact_max_tokens=4 if self.output_token_evidence_v2 else 12,
                    global_max_tokens=4 if self.output_token_evidence_v2 else 12,
                )
            elif self.output_design:
                output = resolve_quote_evidence(output, expansion_plan)
            if self.source_evidence_v10:
                if not (
                    self.output_token_evidence_v3
                    or self.output_token_evidence_v4
                    or self.output_token_evidence_v5
                    or self.output_token_evidence_v6
                    or self.output_token_evidence_v7
                ):
                    output = _resolve_indexed_facts(
                        output,
                        plan,
                        source_anchors,
                        global_window_indices=self.source_evidence_v13,
                        namespaced_source_tokens=self.source_evidence_v15,
                        source_token_plan=expansion_plan if self.output_token_evidence_v2 else None,
                        grouped_source_tokens=self.output_token_evidence_v2,
                    )
                output = _assemble_source_locked_output(output, plan, require_indices=True)
            elif self.source_evidence_v8:
                output = _assemble_source_locked_output(output, plan, require_indices=True)
            elif self.source_evidence_v7:
                output = _assemble_source_locked_output(output, plan)
            if self.claim_grounding:
                output = validate_claim_safety(output, source_text=self.transcript)
            output = original_validator(output)
            chapters = chapter_nodes(output["mindmap"])
            if self.source_evidence:
                expected_outline = plan["outline"]
                actual_outline = output.get("outline")
                if not isinstance(actual_outline, list) or len(actual_outline) != len(
                    expected_outline
                ):
                    raise ValueError("Knowledge expansion changed the source-locked outline")
                for expected, actual, (_group, node) in zip(
                    expected_outline, actual_outline, chapters, strict=True
                ):
                    expected_topics = expected["topics"]
                    actual_topics = node.get("children", [])
                    if (
                        not isinstance(actual, dict)
                        or actual.get("title") != expected["title"]
                        or actual.get("start_seconds") != expected["start_seconds"]
                        or actual.get("preview") != expected["preview"]
                        or actual.get("group") != expected.get("group")
                        or actual.get("source_segment_id") != expected["source_segment_id"]
                        or actual.get("boundary_evidence") != expected["boundary_evidence"]
                        or not isinstance(actual_topics, list)
                        or len(actual_topics) != len(expected_topics)
                    ):
                        raise ValueError("Knowledge expansion changed the source-locked outline")
                    for expected_topic, actual_topic in zip(
                        expected_topics, actual_topics, strict=True
                    ):
                        if (
                            not isinstance(actual_topic, dict)
                            or actual_topic.get("name") != expected_topic["title"]
                            or actual_topic.get("source_segment_ids")
                            != expected_topic["source_segment_ids"]
                        ):
                            raise ValueError("Knowledge expansion changed a source-locked topic")
                        if self.source_evidence_v8 or self.source_evidence_v10:
                            _topic_ids, _topic_range, expanded_topic_ids = (
                                validate_compact_source_segment_refs(
                                    expected_topic.get("source_segment_ids"),
                                    expected_topic.get("source_segment_range"),
                                    source_anchors,
                                    field="source-locked topic source_segment_ids",
                                )
                            )
                            allowed_ids = set(expanded_topic_ids)
                        else:
                            allowed_ids = set(expected_topic["source_segment_ids"])
                        if self.source_evidence_v5 and not self.source_evidence_v8:
                            positions = [
                                index
                                for index, anchor in enumerate(source_anchors)
                                if anchor["segment_id"] in allowed_ids
                            ]
                            if positions:
                                allowed_ids = {
                                    anchor["segment_id"]
                                    for anchor in source_anchors[
                                        min(positions) : max(positions) + 1
                                    ]
                                }
                        facts = actual_topic.get("children")
                        if not isinstance(facts, list) or not facts:
                            raise ValueError("Source-locked topics must contain fact leaves")
                        for fact_index, fact in enumerate(facts):
                            if self.source_evidence_v8 or self.source_evidence_v10:
                                facts[fact_index] = _normalize_compact_fact_source_refs(
                                    fact,
                                    source_anchors,
                                    allowed_ids,
                                    field=f"fact {fact_index}",
                                )
                                continue
                            if (
                                not isinstance(fact, dict)
                                or not isinstance(fact.get("name"), str)
                                or not fact["name"].strip()
                                or fact.get("children")
                            ):
                                raise ValueError("Source-locked facts must be leaf objects")
                            fact_ids = validate_source_segment_ids(
                                fact.get("source_segment_ids"),
                                source_anchors,
                                field="fact source_segment_ids",
                            )
                            if not set(fact_ids).issubset(allowed_ids):
                                raise ValueError("Fact cites a source outside its locked topic")
                return output
            if self.outline_first:
                expected_outline = plan["outline"]
                actual_outline = output["outline"]
                if len(actual_outline) != len(expected_outline):
                    raise ValueError("Knowledge expansion changed the visible outline")
                for expected, actual, (_group, node) in zip(
                    expected_outline, actual_outline, chapters, strict=True
                ):
                    expected_topics = [topic["title"] for topic in expected["topics"]]
                    actual_topics = [child["name"] for child in node.get("children", [])]
                    if (
                        actual.get("title") != expected["title"]
                        or actual.get("start_seconds") != expected["start_seconds"]
                        or actual.get("preview") != expected["preview"]
                        or actual.get("group") != expected.get("group")
                        or actual_topics != expected_topics
                        or any(
                            not isinstance(child, dict) or not child.get("children")
                            for child in node.get("children", [])
                        )
                    ):
                        raise ValueError("Knowledge expansion changed the locked content outline")
                return output
            actual = [
                {
                    "title": node["name"],
                    "start_seconds": node.get("timestamp"),
                    "topics": [child["name"] for child in node.get("children", [])],
                }
                for _, node in chapters
            ]
            if actual != plan["chapters"] or any(group is not None for group, _ in chapters):
                raise ValueError("Knowledge expansion changed the frozen chapter plan")
            return output

        request = {
            **kwargs,
            "system": prompt.system,
            "user": prompt.user,
            "prompt_version": prompt.version,
            "output_validator": validate,
            "citations": [{**meta, "chapter_plan_run_id": plan_run["run_id"]}],
        }

        def validation_feedback(error: ValueError) -> str:
            """Add only the failed field's server-owned token allowlist."""

            message = str(error)
            if "introduces unsupported numeric claims" in message:
                field_hint = (
                    "对问答请直接删除未被该回答 source_indices 支持的数字，保留定性表述。"
                    if message.startswith("qa ")
                    else ""
                )
                return (
                    f"{message}\n该条内容只能保留 source_indices 对应原文中逐字支持的数字；"
                    f"请删除不在所选来源中的数字或收窄陈述，不要换用其它topic的来源。{field_hint}"
                )
            if "introduces unsupported claim strength" in message:
                return (
                    f"{message}\n请把该强化词改成来源能够直接支持的较弱表述，或删除该强化词；"
                    "不要新增来源、不要把比例改写成翻倍/垄断/绝对结论。"
                )
            if "unknown or out-of-scope compact evidence token" in message:
                return (
                    f"{message}\n该事实含有无法解析或超出当前 topic source window 的 "
                    "compact token；"
                    "请删除该 token，改用当前 topic 已给出的 source_indices，或收窄事实表述。"
                    "不要猜测 token、不要跨 topic 借来源，也不要改变锁定的章节和主题。"
                )
            match = re.search(r"fact (\d+)/(\d+)/(\d+)", message)
            if match:
                chapter_index, topic_index, _ = (int(value) for value in match.groups())
                try:
                    allowed = expansion_plan["outline"][chapter_index]["topics"][topic_index][
                        "source_window"
                    ]
                    tokens = [str(row["source_index"]) for row in allowed]
                except (IndexError, KeyError, TypeError):
                    tokens = []
                if tokens:
                    return (
                        f"{message}\n该事实叶只能从以下 source_indices 中选择："
                        f"{json.dumps(tokens, ensure_ascii=False)}"
                    )
            if re.search(r"(?:keywords|qa|highlights)\[\d+\]", message):
                tokens = [str(row["source_index"]) for row in expansion_plan.get(
                    "global_evidence_window", []
                )]
                if tokens:
                    return (
                        f"{message}\n该字段只能从以下 global source_indices 中选择："
                        f"{json.dumps(tokens, ensure_ascii=False)}"
                    )
            return message

        try:
            return self.run_ai(**request)
        except ValueError as exc:
            # Token-based candidates may spend at most two additional audited
            # calls on structured validator diagnoses. Each retry reuses the
            # same planner and strict resolver; it never relaxes source
            # ownership or evidence bounds.
            if not self.output_token_evidence_v7:
                raise
            retry_request = request
            last_error = exc
            for _ in range(2):
                retry_request = {
                    **retry_request,
                    "user": (
                        f"{retry_request['user']}\n\n"
                        "【结构化校验反馈】上一份 JSON 未通过严格来源校验，具体错误如下：\n"
                        f"{validation_feedback(last_error)}\n"
                        "请只修复该错误后重新输出完整 JSON。不要删减已锁定的章节、主题或七类字段，"
                        "也不要添加任何未被协议要求的 source 字段。"
                    ),
                }
                try:
                    return self.run_ai(**retry_request)
                except ValueError as retry_error:
                    last_error = retry_error
            raise last_error from None
