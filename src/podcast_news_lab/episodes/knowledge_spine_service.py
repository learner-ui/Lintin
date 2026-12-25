"""Shared-spine planning, drafting and source editing for episode knowledge."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from typing import Any

from podcast_news_lab.episodes.knowledge_chapters import validate_chapter_identity
from podcast_news_lab.episodes.knowledge_highlights import clean_selected_highlight_display
from podcast_news_lab.episodes.knowledge_reading_edit import (
    apply_reading_edits,
    reading_copyedit_batches,
    reading_edit_batches,
    reading_edit_items,
    validate_reading_edits,
)
from podcast_news_lab.episodes.knowledge_spine import (
    assemble_spine_output,
    build_spine_source_catalog,
    validate_spine_plan,
)
from podcast_news_lab.episodes.knowledge_spine_evidence import (
    materialize_reading_output,
    reading_draft_with_sources,
    resolve_spine_evidence,
)
from podcast_news_lab.knowledge_pipeline import validate_knowledge_map_output
from podcast_news_lab.transcript_cleanup_rules import normalize_cleanup_candidate


class EditorialStageExhausted(ValueError):
    """An editorial stage used its one corrective attempt; do not repeat the pipeline."""


class EditorialSpineKnowledgeGeneration:
    """Plan once, write seven fields, and verify against their original context."""

    def __init__(
        self,
        *,
        get_prompt: Callable[[str], Any],
        run_ai: Callable[..., dict[str, Any]],
        reusable_runs: Callable[..., list[Mapping[str, Any]]] | None = None,
        language_instructions: Callable[[str], str],
        plain_text: Callable[[str], str],
        podcast_editorial_hint: Callable[[int], dict[str, Any] | None] | None = None,
    ) -> None:
        self.get_prompt = get_prompt
        self.run_ai = run_ai
        self.reusable_runs = reusable_runs
        self.language_instructions = language_instructions
        self.plain_text = plain_text
        self.podcast_editorial_hint = podcast_editorial_hint

    def _run_editorial_stage(self, **kwargs: Any) -> dict[str, Any]:
        """One source-preserving correction attempt for an invalid editorial response."""
        try:
            return self.run_ai(**kwargs)
        except ValueError as exc:
            retry = {
                **kwargs,
                "user": kwargs["user"]
                + (
                    "\n<validation_feedback>\n上一份输出未通过："
                    + str(exc)
                    + "。重新核对提供的索引范围与原文，修正输出；不要猜索引、"
                    "放宽来源或把没有依据的断言挪到合法索引。返回完整JSON。"
                    "\n</validation_feedback>"
                ),
            }
            try:
                return self.run_ai(**retry)
            except ValueError as retry_error:
                raise EditorialStageExhausted(str(retry_error)) from retry_error

    def _reusable_stage(
        self,
        *,
        episode_id: int,
        provider: Mapping[str, Any],
        prompt_version: str,
        system: str,
        user: str,
        segments: Sequence[Mapping[str, Any]],
        task: str = "knowledge.plan",
    ) -> dict[str, Any] | None:
        """Reuse a successful intermediate stage with the exact audited input identity."""

        if self.reusable_runs is None:
            return None
        try:
            candidates = self.reusable_runs(
                task=task,
                episode_id=episode_id,
                provider=dict(provider),
                prompt_version=prompt_version,
                system=system,
                user=user,
                limit=1,
            )
        except Exception:  # noqa: BLE001 - cache lookup must never block generation
            return None
        for candidate in candidates:
            try:
                raw_output = candidate.get("output_json")
                if isinstance(raw_output, Mapping):
                    output = dict(raw_output)
                else:
                    output = json.loads(str(raw_output or "{}"))
                normalized = (
                    validate_spine_plan(output, segments) if task == "knowledge.plan" else output
                )
                if not isinstance(normalized, dict):
                    continue
                run_id = str(candidate["id"])
            except (KeyError, TypeError, ValueError, json.JSONDecodeError):
                continue
            return {
                "run_id": run_id,
                "output": normalized,
                "reused": True,
                "prompt_version": prompt_version,
            }
        return None

    def generate(
        self,
        episode_id: int,
        *,
        episode: Mapping[str, Any],
        transcript: str,
        transcript_language: str,
        segments: Sequence[Mapping[str, Any]],
        corrected_sha256: str,
        provider: Mapping[str, Any],
        provider_id: int | None,
    ) -> dict[str, Any]:
        source_catalog = build_spine_source_catalog(segments)
        episode = dict(episode)
        source_meta = {
            "episode_id": episode_id,
            "title": str(episode["title"]),
            "podcast": str(episode["podcast_title"]),
            "podcast_author": str(episode["podcast_author"]),
            "show_notes": self.plain_text(str(episode["description"] or ""))[:8000],
            "transcript_language": transcript_language,
            "duration_seconds": episode["duration_seconds"],
            "corrected_sha256": corrected_sha256,
            "knowledge_scope": {
                "mode": "editorial_spine",
                "phase": "plan",
                "sent_character_count": len(transcript),
                "full_transcript_sent": True,
                "source_segment_count": len(segments),
                "source_catalog_count": len(source_catalog),
                "source_index_min": 0,
                "source_index_max_inclusive": len(segments) - 1,
            },
        }
        plan_definition = self.get_prompt("episode.knowledge.spine.plan")
        if self.podcast_editorial_hint and episode.get("podcast_id") is not None:
            hint = self.podcast_editorial_hint(
                int(episode["podcast_id"])
            )
            source_meta["podcast_format_hint"] = (
                hint if hint and hint.get("source_episode_id") != episode_id else None
            )
        if "full_planning_source_catalog" in plan_definition.constraints:
            source_catalog = [
                {**item, "text": segments[item["source_index"]]["text"]} for item in source_catalog
            ]

        def validate_plan(output):
            normalized = validate_spine_plan(output, segments)
            if (
                "transcript_editorial_profile" in plan_definition.constraints
                and "editorial_profile" not in normalized
            ):
                raise ValueError("Reading plan requires transcript editorial profile")
            if "chapter_preview_not_sentence_count" in plan_definition.constraints and any(
                "preview" not in chapter for chapter in normalized["chapters"]
            ):
                raise ValueError("Editorial spine v2 requires chapter-level preview")
            return normalized

        plan_prompt = plan_definition.render(
            source_meta_json=json.dumps(source_meta, ensure_ascii=False),
            source_catalog_json=json.dumps(source_catalog, ensure_ascii=False),
            transcript=transcript,
            language_instructions=self.language_instructions(transcript_language),
        )
        plan_run = self._reusable_stage(
            episode_id=episode_id,
            provider=provider,
            prompt_version=plan_prompt.version,
            system=plan_prompt.system,
            user=plan_prompt.user,
            segments=segments,
        )
        if plan_run is None:
            plan_runner = (
                self._run_editorial_stage
                if "transcript_editorial_profile" in plan_definition.constraints
                else self.run_ai
            )
            plan_run = plan_runner(
                task="knowledge.plan",
                system=plan_prompt.system,
                user=plan_prompt.user,
                episode_id=episode_id,
                citations=[{**source_meta, "stage": "spine.plan",
                            "prompt_id": plan_prompt.prompt_id}],
                json_output=True,
                provider_json_format=True,
                provider_id=provider_id,
                prompt_version=plan_prompt.version,
                output_validator=validate_plan,
            )
        locked_plan = validate_plan(plan_run["output"])
        render_meta = {
            **source_meta,
            "knowledge_scope": {
                **source_meta["knowledge_scope"],
                "phase": "render",
                "spine_plan_run_id": plan_run["run_id"],
            },
        }
        render_definition = self.get_prompt("episode.knowledge.spine.render")
        complete_support = "complete_support_preserved" in render_definition.constraints
        render_plan = (
            {
                "chapters": [
                    {
                        **chapter,
                        "chapter_index": ci,
                        "topics": [
                            {**topic, "topic_index": ti}
                            for ti, topic in enumerate(chapter["topics"])
                        ],
                    }
                    for ci, chapter in enumerate(locked_plan["chapters"])
                ]
            }
            if complete_support
            else locked_plan
        )
        if "editorial_profile" in locked_plan:
            render_plan["editorial_profile"] = locked_plan["editorial_profile"]
        render_prompt = render_definition.render(
            source_meta_json=json.dumps(render_meta, ensure_ascii=False),
            locked_spine_json=json.dumps(render_plan, ensure_ascii=False),
            transcript=transcript,
            language_instructions=self.language_instructions(transcript_language),
            **(
                {
                    "source_catalog_json": json.dumps(
                        [
                            {
                                "source_index": index,
                                "text": segment["text"],
                                "nonspace_characters": len("".join(segment["text"].split())),
                                "start_seconds": segment.get("start_seconds"),
                            }
                            for index, segment in enumerate(segments)
                        ],
                        ensure_ascii=False,
                    )
                }
                if complete_support
                else {}
            ),
        )

        def validate(output: dict[str, Any]) -> dict[str, Any]:
            if "reading_source_units" in render_definition.constraints:
                output = materialize_reading_output(output, segments)
            final_plan = deepcopy(locked_plan)
            if "source_editor_review" in render_definition.constraints:
                previews = output.get("chapter_previews")
                if isinstance(previews, list) and all(isinstance(p, Mapping) for p in previews):
                    if [p.get("chapter_index") for p in previews] != list(
                        range(len(final_plan["chapters"]))
                    ):
                        raise ValueError("Source editor changed chapter preview identity")
                    previews = [p.get("preview") for p in previews]
                if (
                    not isinstance(previews, list)
                    or len(previews) != len(final_plan["chapters"])
                    or any(not isinstance(text, str) or not text.strip() for text in previews)
                ):
                    raise ValueError("Source editor requires one preview per locked chapter")
                for chapter, preview in zip(final_plan["chapters"], previews, strict=True):
                    chapter["preview"] = preview
            assembled = assemble_spine_output(
                output,
                final_plan,
                episode_title=str(episode["title"]),
                segments=segments,
                transcript=transcript,
            )
            if complete_support:
                assembled = resolve_spine_evidence(assembled, output, locked_plan, segments)
            return validate_chapter_identity(
                validate_knowledge_map_output(assembled),
                allowed_times={
                    value
                    for value in (segment.get("start_seconds") for segment in segments)
                    if isinstance(value, (int, float)) and not isinstance(value, bool)
                },
                require_three_level=True,
            )

        if "source_editor_review" in render_definition.constraints:
            draft = self._reusable_stage(
                task="knowledge.draft",
                episode_id=episode_id,
                provider=provider,
                prompt_version=render_prompt.version,
                system=render_prompt.system,
                user=render_prompt.user,
                segments=segments,
            )
            def validate_draft(output):
                if "local_reading_copyedit" in render_definition.constraints:
                    try:
                        reading_edit_items(output, locked_plan, segments)
                        if "selected_highlight_quotes" in render_definition.constraints and any(
                            not isinstance(item.get("quote"), str) or not item["quote"].strip()
                            for item in output["highlights"]
                        ):
                            raise ValueError("Highlight draft requires a selected quote")
                        # Exact quotations are checked after source copyediting;
                        # a draft may contain wording the editor needs to correct.
                    except (KeyError, IndexError, TypeError) as exc:
                        raise ValueError(
                            f"Reading draft missing or invalid field: {exc}"
                        ) from exc
                return output

            if draft is not None:
                try:
                    validate_draft(draft["output"])
                except ValueError:
                    draft = None
            if draft is None:
                draft = self._run_editorial_stage(
                    task="knowledge.draft",
                    system=render_prompt.system,
                    user=render_prompt.user,
                    episode_id=episode_id,
                    citations=[{**render_meta, "stage": "spine.draft",
                                "prompt_id": render_prompt.prompt_id}],
                    json_output=True,
                    provider_json_format=True,
                    provider_id=provider_id,
                    prompt_version=render_prompt.version,
                    output_validator=validate_draft,
                )
            review_definition = self.get_prompt("episode.knowledge.spine.review")
            if "local_reading_copyedit" in render_definition.constraints:
                edited, locked_plan, edit_runs = self._copyedit(
                    draft=draft["output"], plan=locked_plan, segments=segments,
                    episode_id=episode_id, provider=provider, provider_id=provider_id,
                    transcript_language=transcript_language, render_meta=render_meta,
                )
                final_definition = self.get_prompt("episode.knowledge.spine.summary")
                final_prompt = final_definition.render(
                    source_meta_json=json.dumps(render_meta, ensure_ascii=False),
                    locked_spine_json=json.dumps(
                        {**locked_plan, "takeaways": edited["takeaways"]}, ensure_ascii=False
                    ),
                    source_catalog_json=json.dumps(
                        [{"source_index": i, "text": s["text"]}
                         for i, s in enumerate(segments)], ensure_ascii=False,
                    ),
                    transcript=transcript,
                    language_instructions=self.language_instructions(transcript_language),
                )

                if "direct_final_overview" in final_definition.constraints:
                    def finalize_overview(output):
                        return validate({
                            **edited,
                            "summary": output.get("summary"),
                            "summary_source_indices": output.get("summary_source_indices"),
                        })

                    return self._run_editorial_stage(
                        task="knowledge", system=final_prompt.system, user=final_prompt.user,
                        episode_id=episode_id, provider_id=provider_id, json_output=True,
                        provider_json_format=True, prompt_version=final_prompt.version,
                        output_validator=finalize_overview,
                        citations=[{
                            **render_meta, "stage": "reading.final",
                            "prompt_id": final_prompt.prompt_id,
                            "spine_plan_prompt_id": plan_definition.prompt_id,
                            "spine_plan_prompt_version": plan_definition.version,
                            "spine_plan_run_id": plan_run["run_id"],
                            "draft_run_id": draft["run_id"],
                            "draft_prompt_id": render_definition.prompt_id,
                            "draft_prompt_version": render_definition.version,
                            "copyedit_runs": edit_runs,
                        }],
                    )

                summary_run = self._reusable_stage(
                    task="knowledge.summary", episode_id=episode_id, provider=provider,
                    prompt_version=final_prompt.version, system=final_prompt.system,
                    user=final_prompt.user, segments=segments,
                )
                if summary_run is None:
                    summary_run = self._run_editorial_stage(
                        task="knowledge.summary", system=final_prompt.system,
                        user=final_prompt.user,
                        episode_id=episode_id, provider_id=provider_id, json_output=True,
                        provider_json_format=True, prompt_version=final_prompt.version,
                        citations=[{**render_meta, "stage": "reading.summary",
                                    "prompt_id": final_prompt.prompt_id}],
                    )
                summary_item = [{
                    "id": "summary/0", "kind": "summary",
                    "source": [{"source_index": i,
                                "text": normalize_cleanup_candidate(str(s["text"]))}
                               for i, s in enumerate(segments)],
                    "draft": {"text": summary_run["output"].get("summary")},
                    "source_indices": summary_run["output"].get("summary_source_indices"),
                }]
                edit_definition = self.get_prompt("episode.knowledge.spine.edit")
                final_edit_prompt = edit_definition.render(
                    items_json=json.dumps(summary_item, ensure_ascii=False),
                    language_instructions=self.language_instructions(transcript_language),
                )

                def finalize(output):
                    revision = validate_reading_edits(output, summary_item)["edits"][0]
                    return validate({**edited, "summary": revision["content"]["text"],
                                     "summary_source_indices": revision["source_indices"]})

                return self._run_editorial_stage(
                    task="knowledge", system=final_edit_prompt.system, user=final_edit_prompt.user,
                    episode_id=episode_id, provider_id=provider_id, json_output=True,
                    provider_json_format=True, prompt_version=final_edit_prompt.version,
                    output_validator=finalize,
                    citations=[{
                        **render_meta, "stage": "reading.final",
                        "prompt_id": final_edit_prompt.prompt_id,
                        "summary_run_id": summary_run["run_id"],
                        "summary_prompt_id": final_definition.prompt_id,
                        "summary_prompt_version": final_definition.version,
                        "spine_plan_prompt_id": plan_definition.prompt_id,
                        "spine_plan_prompt_version": plan_definition.version,
                        "spine_plan_run_id": plan_run["run_id"],
                        "draft_run_id": draft["run_id"],
                        "draft_prompt_id": render_definition.prompt_id,
                        "draft_prompt_version": render_definition.version,
                        "copyedit_runs": edit_runs,
                    }],
                )
            draft_to_check = (
                reading_draft_with_sources(draft["output"], locked_plan, segments)
                if "reading_source_units" in render_definition.constraints else draft["output"]
            )
            render_prompt = review_definition.render(
                source_meta_json=json.dumps(render_meta, ensure_ascii=False),
                locked_spine_json=json.dumps(render_plan, ensure_ascii=False),
                source_catalog_json=json.dumps(
                    [
                        {"source_index": index, "text": segment["text"]}
                        for index, segment in enumerate(segments)
                    ],
                    ensure_ascii=False,
                ),
                transcript=transcript,
                language_instructions=self.language_instructions(transcript_language),
                draft_json=json.dumps(draft_to_check, ensure_ascii=False),
            )
            render_meta = {**render_meta, "draft_run_id": draft["run_id"],
                           "draft_prompt_id": render_definition.prompt_id,
                           "draft_prompt_version": render_definition.version}
        final_runner = (
            self._run_editorial_stage
            if "source_editor_review" in render_definition.constraints
            else self.run_ai
        )
        return final_runner(
            task="knowledge",
            system=render_prompt.system,
            user=render_prompt.user,
            episode_id=episode_id,
            citations=[
                {
                    **render_meta,
                    "stage": "spine.render",
                    "prompt_id": render_prompt.prompt_id,
                    "spine_plan_run_id": plan_run["run_id"],
                    "spine_plan_prompt_id": plan_definition.prompt_id,
                    "spine_plan_prompt_version": plan_definition.version,
                }
            ],
            json_output=True,
            provider_json_format=True,
            provider_id=provider_id,
            prompt_version=render_prompt.version,
            output_validator=validate,
        )

    def _copyedit(
        self, *, draft, plan, segments, episode_id, provider, provider_id,
        transcript_language, render_meta,
    ):
        definition = self.get_prompt("episode.knowledge.spine.edit")
        highlight_definition = (
            self.get_prompt("episode.knowledge.highlights.edit")
            if "dedicated_highlight_copyedit" in definition.constraints else None
        )
        items = reading_edit_items(draft, plan, segments, quote_candidates=bool(
            highlight_definition
            and "source_quote_options" in highlight_definition.constraints
        ), extended_highlight_context=bool(highlight_definition
            and "extended_highlight_context" in highlight_definition.constraints),
            sentence_quote_options=bool(highlight_definition
                and "sentence_quote_options" in highlight_definition.constraints))
        batches = (
            reading_copyedit_batches(items)
            if "dedicated_highlight_copyedit" in definition.constraints
            else reading_edit_batches(items)
        )

        def edit_batch(indexed_batch):
            batch_index, batch = indexed_batch
            batch_definition = (
                self.get_prompt("episode.knowledge.highlights.edit")
                if "dedicated_highlight_copyedit" in definition.constraints
                and batch[0]["kind"] == "highlights"
                else definition
            )
            # A weak draft quote anchors the editor to the same fragment even
            # when a clearer complete sentence exists in this original topic.
            prompt_items = (
                [{key: item[key] for key in ("id", "source", "quote_candidates") if key in item}
                 for item in batch]
                if "source_only_highlight_selection" in batch_definition.constraints
                else batch
            )
            if "faithful_highlight_display" in batch_definition.constraints:
                # The old explanation can overstate the source and anchor the
                # editor to a whole paragraph. It is not evidence for the card.
                prompt_items = [{
                    "id": item["id"], "source": item["source"],
                    "focus_source_indices": item["source_indices"],
                    "draft": {"quote": item["draft"]["quote"]},
                } for item in batch]
            prompt = batch_definition.render(
                items_json=json.dumps(prompt_items, ensure_ascii=False),
                language_instructions=self.language_instructions(transcript_language),
            )
            faithful_display = "faithful_highlight_display" in batch_definition.constraints
            cached = self._reusable_stage(
                task="knowledge.edit", episode_id=episode_id, provider=provider,
                prompt_version=prompt.version, system=prompt.system, user=prompt.user,
                segments=segments,
            )
            if cached is not None:
                checked = validate_reading_edits(
                    cached["output"], batch, faithful_highlight_display=faithful_display,
                )
                return {**cached, "output": checked}

            def validate_batch(output):
                checked = validate_reading_edits(
                    output, batch, faithful_highlight_display=faithful_display,
                )
                if "deterministic_highlight_display" in batch_definition.constraints:
                    for edit in checked["edits"]:
                        content = edit["content"]
                        content["display_quote"] = clean_selected_highlight_display(
                            content["quote"]
                        )
                return checked

            return self._run_editorial_stage(
                task="knowledge.edit", system=prompt.system, user=prompt.user,
                episode_id=episode_id, provider_id=provider_id, json_output=True,
                provider_json_format=True, prompt_version=prompt.version,
                output_validator=validate_batch,
                citations=[{**render_meta, "stage": "reading.copyedit",
                            "batch_index": batch_index, "batch_count": len(batches),
                            "prompt_id": prompt.prompt_id, "item_ids": [i["id"] for i in batch]}],
            )

        with ThreadPoolExecutor(max_workers=2) as executor:
            runs = list(executor.map(edit_batch, enumerate(batches, start=1)))
        edits = [edit for run in runs for edit in run["output"]["edits"]]
        edited, final_plan = apply_reading_edits(draft, plan, edits)
        return edited, final_plan, [
            {"run_id": run["run_id"],
             "prompt_id": ("episode.knowledge.highlights.edit"
                           if "dedicated_highlight_copyedit" in definition.constraints
                           and batch[0]["kind"] == "highlights" else definition.prompt_id),
             "prompt_version": run.get("prompt_version", definition.version)}
            for batch, run in zip(batches, runs, strict=True)
        ]
