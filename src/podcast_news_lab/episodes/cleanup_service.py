"""Application service for faithful, segment-preserving transcript cleanup."""

from __future__ import annotations

import json
import os
import re
import uuid
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import submit_in_context
from podcast_news_lab.ai.run_service import effective_reasoning_effort
from podcast_news_lab.asr.faithful import render_faithful_markdown
from podcast_news_lab.schemas import TranscriptSegment
from podcast_news_lab.search.indexing import CORRECTED_INDEX_VERSION, build_corrected_chunks
from podcast_news_lab.transcript_cleanup_rules import (
    apply_contextual_entity_resolutions,
    normalize_cleanup_candidate,
)
from podcast_news_lab.transcript_cleanup_validation import validate_cleanup_output
from podcast_news_lab.transcript_entity_resolution import (
    apply_web_verified_resolutions,
    resolve_entity_candidates,
)
from podcast_news_lab.transcript_publication import (
    PublishedArtifact,
    PublishedTranscriptChunk,
    TranscriptPublicationStore,
)
from podcast_news_lab.transcript_text import (
    build_timed_transcript_sentences,
    parse_markdown_sections,
)


class EpisodeCleanupConflict(ValueError):
    """The episode has no source segments suitable for cleanup."""

    status_code = 409


class CleanupTextOutputError(ValueError):
    """Received text fields failed validation; transport failures never use recovery."""


def _invalid_cleanup_structure(output: Mapping[str, Any]) -> bool:
    rows = output.get("segments")
    entities = output.get("entity_candidates", [])
    return (
        not isinstance(rows, list)
        or not 1 <= len(rows) <= 5000
        or any(not isinstance(row, dict) for row in rows)
        or not isinstance(entities, list)
        or len(entities) > 48
    )


def _invalid_cleanup_text(output: Mapping[str, Any]) -> bool:
    rows = output.get("segments")
    return isinstance(rows, list) and any(
        isinstance(row, dict)
        and (
            not isinstance(row.get("corrected_text"), str)
            or not 1 <= len(row["corrected_text"]) <= 12000
            or not row["corrected_text"].strip()
        )
        for row in rows
    )


def _cleanup_packets(batch: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Bound new work before sending; do not alter old logical cache identities."""
    packets, current, size = [], [], 0
    for row in batch:
        count = len(json.dumps(row, ensure_ascii=False, separators=(",", ":")))
        if current and (len(current) >= 64 or size + count > 12000):
            packets.append(current)
            current, size = [], 0
        current.append(row)
        size += count
    if current:
        packets.append(current)
    return packets


def _cleanup_workers() -> int:
    """Overlapping cleanup requests per level (batches, and packets within one batch).

    Default 3: with thinking off a ~20-minute episode's three packets finish in one round;
    rate-limited keys rotate (ADR 0001 §4). ``PNLAB_TRANSCRIPT_CLEANUP_WORKERS`` 1-4."""
    try:
        return min(4, max(1, int(os.environ.get("PNLAB_TRANSCRIPT_CLEANUP_WORKERS", "3"))))
    except ValueError:
        return 3


def _run_in_order(
    run: Callable[..., dict[str, Any]], items: list[tuple[int, Any]], workers: int
) -> list[dict[str, Any]]:
    """Run independent cleanup requests with bounded overlap, results in transcript order.

    Worker threads carry the requesting user (actor context). After one failure, queued
    paid calls are cancelled; already-running requests may finish and become checkpoints."""
    if workers == 1 or len(items) == 1:
        return [run(index, item) for index, item in items]
    with ThreadPoolExecutor(
        max_workers=min(workers, len(items)), thread_name_prefix="pnlab-transcript-cleanup"
    ) as executor:
        submit = submit_in_context(executor.submit)
        futures = [submit(run, index, item) for index, item in items]
        try:
            return [future.result() for future in futures]
        except Exception:
            for future in futures:
                future.cancel()
            raise


def _merge_cleanup_children(children: list[dict[str, Any]]) -> dict[str, Any]:
    merged = dict(children[-1])
    merged["run_ids"] = [
        run for child in children for run in child.get("run_ids", [child["run_id"]])
    ]
    merged["output"] = {
        key: [item for child in children for item in child["output"].get(key, [])]
        for key in {
            key
            for child in children
            for key, value in child["output"].items()
            if isinstance(value, list)
        }
    }
    return merged


class EpisodeCleanupService:
    """Run bounded cleanup batches and atomically publish a corrected projection."""

    def __init__(
        self,
        data_root: Path,
        *,
        transcript_publication: TranscriptPublicationStore,
        episode_loader: Callable[[int], Mapping[str, Any]],
        transcript_segments: Callable[[int], list[dict[str, Any]]],
        raw_corrected_path: Callable[[int], Path],
        provider_loader: Callable[[int | None], Mapping[str, Any]],
        reusable_runs: Callable[..., list[dict[str, Any]]],
        build_batches: Callable[[list[dict[str, Any]]], list[list[dict[str, Any]]]],
        glossary_builder: Callable[..., dict[str, Any]],
        get_prompt: Callable[[str], Any],
        run_ai: Callable[..., dict[str, Any]],
        detect_language: Callable[[list[str]], str],
        language_instructions: Callable[[str], str],
        plain_text: Callable[[str], str],
        source_digest: Callable[[Path], str],
        entity_search: Callable[..., Any],
        transcript_words: Callable[[int], list[dict[str, Any]]],
    ) -> None:
        self.data_root = data_root
        self.transcript_publication = transcript_publication
        self.episode_loader = episode_loader
        self.transcript_segments = transcript_segments
        self.raw_corrected_path = raw_corrected_path
        self.provider_loader = provider_loader
        self.reusable_runs = reusable_runs
        self.build_batches = build_batches
        self.glossary_builder = glossary_builder
        self.get_prompt = get_prompt
        self.run_ai = run_ai
        self.detect_language = detect_language
        self.language_instructions = language_instructions
        self.plain_text = plain_text
        self.source_digest = source_digest
        self.entity_search = entity_search
        self.transcript_words = transcript_words

    def _reusable_run(
        self,
        *,
        episode_id: int,
        provider_id: int,
        provider_name: str,
        base_url: str,
        api_mode: str,
        reasoning_effort: str,
        model: str,
        prompt_version: str,
        system: str,
        user: str,
        batch: Sequence[Mapping[str, Any]],
    ) -> dict[str, Any] | None:
        """Reuse one complete cleanup batch without another provider call."""

        rows = self.reusable_runs(
            task="transcript.cleanup",
            episode_id=episode_id,
            provider={
                "id": provider_id,
                "provider_name": provider_name,
                "base_url": base_url,
                "api_mode": api_mode,
                "reasoning_effort": reasoning_effort,
                "model": model,
            },
            prompt_version=prompt_version,
            system=system,
            user=user,
        )
        if not rows:
            return None
        row = rows[0]
        try:
            output = json.loads(str(row["output_json"] or "{}"))
        except json.JSONDecodeError:
            return None
        if not isinstance(output, dict):
            return None
        segments = output.get("segments")
        if not isinstance(segments, list):
            return None
        expected_ids = [str(item["segment_id"]) for item in batch]
        actual_ids = [str(item.get("segment_id")) for item in segments if isinstance(item, dict)]
        if len(actual_ids) != len(segments) or actual_ids != expected_ids:
            return None
        return {
            "run_id": str(row["id"]),
            "provider": str(row["provider_name"]),
            "model": str(row["model"]),
            "output": output,
            "reused": True,
            "latency_ms": 0,
        }

    def _process_batch(
        self,
        episode_id: int,
        *,
        episode: Mapping[str, Any],
        base_path: Path,
        provider_settings: Mapping[str, Any],
        batches: list[list[dict[str, Any]]],
        batch_index: int,
        batch: list[dict[str, Any]],
        transcript_language: str,
        glossary: Mapping[str, Any],
        recovery_part: int | None = None,
        packet: tuple[int, int] | None = None,
    ) -> dict[str, Any]:
        source_meta = {
            "episode_id": episode_id,
            "title": str(episode["title"]),
            "podcast": str(episode["podcast_title"]),
            "podcast_author": str(episode["podcast_author"] or ""),
            "show_notes": self.plain_text(str(episode["description"] or ""))[:8000],
            "transcript_language": transcript_language,
            "duration_seconds": episode["duration_seconds"],
            "base_corrected_sha256": self.source_digest(base_path),
            "batch_index": batch_index,
            "batch_count": len(batches),
            "full_transcript_sent": len(batches) == 1,
            "fidelity_mode": "segment_preserving",
        }
        if recovery_part is not None:
            source_meta["recovery_part"] = recovery_part
            source_meta["recovery_parts"] = 2
            source_meta["full_transcript_sent"] = False
        if packet is not None:
            source_meta["packet_index"], source_meta["packet_count"] = packet
            source_meta["full_transcript_sent"] = False
        prompt = self.get_prompt("transcript.cleanup").render(
            source_meta_json=json.dumps(source_meta, ensure_ascii=False),
            glossary_json=json.dumps(glossary, ensure_ascii=False),
            segments_json=json.dumps(batch, ensure_ascii=False),
            language_instructions=self.language_instructions(transcript_language),
        )

        def validate_and_resolve_entities(
            output: dict[str, Any],
            *,
            cleanup_batch: list[dict[str, Any]] = batch,
        ) -> dict[str, Any]:
            if _invalid_cleanup_structure(output) or _invalid_cleanup_text(output):
                raise CleanupTextOutputError(
                    "Invalid cleanup structure or corrected_text; "
                    "expected complete segments and bounded annotations"
                )
            validated = validate_cleanup_output(
                output,
                cleanup_batch,
                allowed_entity_context=[
                    *glossary["verified_context"],
                    str(glossary.get("transcript_context_excerpt") or ""),
                    *(str(item.get("candidate_text") or "") for item in cleanup_batch),
                ],
            )
            automatic_alias_candidates: list[dict[str, Any]] = []
            for segment in validated["segments"]:
                corrected_text = str(segment.get("corrected_text") or "")
                for change in segment.get("changes", []):
                    if change.get("type") != "token_merge":
                        continue
                    merged = normalize_cleanup_candidate(str(change.get("target") or ""))
                    source_text = normalize_cleanup_candidate(str(change.get("source") or ""))
                    merged_source = merged
                    prefixed = re.search(
                        rf"(?<![A-Za-z0-9])([A-Z])\s+{re.escape(merged)}"
                        rf"(?![A-Za-z0-9])",
                        corrected_text,
                    )
                    if prefixed is not None:
                        merged_source = prefixed.group(0)
                    if (
                        " " in source_text
                        and merged.isascii()
                        and len(merged) >= 4
                        and merged.upper() == merged
                        and merged_source in corrected_text
                    ):
                        automatic_alias_candidates.append(
                            {
                                "segment_id": str(segment["segment_id"]),
                                "source_text": merged_source,
                                "candidate_text": "",
                                "context_hint": corrected_text[:160],
                                "confidence": float(change.get("confidence") or 0.86),
                            }
                        )
            if automatic_alias_candidates:
                validated["entity_candidates"] = [
                    *validated.get("entity_candidates", []),
                    *automatic_alias_candidates,
                ]
            candidates_with_context = [
                {
                    **candidate,
                    # Whole-episode titles swamp short local spelling queries
                    # in multi-story news. The resolver already adds this segment.
                    "context_hint": str(candidate.get("context_hint") or "")[:160],
                }
                for candidate in validated.get("entity_candidates", [])
            ]
            decisions = resolve_entity_candidates(
                candidates_with_context,
                segment_text_by_id={
                    str(item["segment_id"]): " ".join(
                        part
                        for part in (
                            str(item.get("candidate_text") or ""),
                            str(
                                next(
                                    (
                                        segment.get("corrected_text")
                                        for segment in validated["segments"]
                                        if str(segment.get("segment_id")) == str(item["segment_id"])
                                    ),
                                    "",
                                )
                            ),
                        )
                        if part
                    )
                    for item in cleanup_batch
                },
                search=self.entity_search,
                context_terms=glossary.get("verified_context", []),
            )
            resolved = apply_web_verified_resolutions(validated, decisions)
            # Exact show/author metadata is local evidence and should not
            # depend on a model emitting an entity candidate. Apply the
            # narrowly scoped CJK alias repair after web-gated changes so the
            # audit still distinguishes local and network evidence.
            return apply_contextual_entity_resolutions(
                resolved,
                context_terms=[
                    str(glossary.get("episode_title") or ""),
                    str(glossary.get("podcast_title") or ""),
                    str(glossary.get("podcast_author") or ""),
                ],
            )

        result = self._reusable_run(
            episode_id=episode_id,
            provider_id=int(provider_settings["id"]),
            provider_name=str(provider_settings["provider_name"]),
            base_url=str(provider_settings["base_url"]),
            api_mode=str(provider_settings["api_mode"]),
            reasoning_effort=effective_reasoning_effort(
                "transcript.cleanup", str(provider_settings["reasoning_effort"])
            ),
            model=str(provider_settings["model"] or ""),
            prompt_version=prompt.version,
            system=prompt.system,
            user=prompt.user,
            batch=batch,
        )
        if result is None and packet is None and recovery_part is None:
            packets = _cleanup_packets(batch)
            if len(packets) > 1:
                # Packets are independent requests; one long batch used to send them one
                # after another (three 3-4 minute calls for a 19-minute episode).
                return _merge_cleanup_children(
                    _run_in_order(
                        lambda index, rows: self._process_batch(
                            episode_id,
                            episode=episode,
                            base_path=base_path,
                            provider_settings=provider_settings,
                            batches=batches,
                            batch_index=batch_index,
                            batch=rows,
                            transcript_language=transcript_language,
                            glossary=glossary,
                            packet=(index, len(packets)),
                        ),
                        list(enumerate(packets, start=1)),
                        _cleanup_workers(),
                    )
                )
        if result is None:
            try:
                result = self.run_ai(
                    task="transcript.cleanup",
                    system=prompt.system,
                    user=prompt.user,
                    episode_id=episode_id,
                    citations=[source_meta],
                    json_output=True,
                    provider_json_format=True,
                    provider_id=int(provider_settings["id"]),
                    prompt_version=prompt.version,
                    output_validator=validate_and_resolve_entities,
                )
            except CleanupTextOutputError:
                # One bounded split of the received bad batch. Whole source rows,
                # independent prompt identities, strict validators and existing cache.
                if recovery_part is not None or len(batch) < 2:
                    raise
                middle = len(batch) // 2
                children = [
                    self._process_batch(
                        episode_id,
                        episode=episode,
                        base_path=base_path,
                        provider_settings=provider_settings,
                        batches=batches,
                        batch_index=batch_index,
                        batch=part,
                        transcript_language=transcript_language,
                        glossary=glossary,
                        recovery_part=index,
                        packet=packet,
                    )
                    for index, part in enumerate((batch[:middle], batch[middle:]), start=1)
                ]
                return _merge_cleanup_children(children)
        return result

    def generate(self, episode_id: int, *, provider_id: int | None) -> dict[str, Any]:
        episode = self.episode_loader(episode_id)
        base_path = self.raw_corrected_path(episode_id)
        source_segments = self.transcript_segments(episode_id)
        if not source_segments:
            raise EpisodeCleanupConflict("没有可供忠实校订的逐字稿片段。")
        provider_settings = dict(self.provider_loader(provider_id))
        batches = self.build_batches(source_segments)
        transcript_language = self.detect_language(
            [str(segment.get("text") or "") for segment in source_segments]
        )
        glossary = self.glossary_builder(
            episode_title=str(episode["title"]),
            podcast_title=str(episode["podcast_title"]),
            podcast_author=str(episode["podcast_author"] or ""),
            description=str(episode["description"] or ""),
            transcript_language=transcript_language,
            segments=[
                {"candidate_text": normalize_cleanup_candidate(str(segment["text"]))}
                for segment in source_segments
            ],
        )

        batch_results = _run_in_order(
            lambda batch_index, batch: self._process_batch(
                episode_id,
                episode=episode,
                base_path=base_path,
                provider_settings=provider_settings,
                batches=batches,
                batch_index=batch_index,
                batch=batch,
                transcript_language=transcript_language,
                glossary=glossary,
            ),
            list(enumerate(batches, start=1)),
            _cleanup_workers(),
        )

        corrected_by_id: dict[str, str] = {}
        changed_by_id: dict[str, list[dict[str, Any]]] = {}
        rejected_segments: list[dict[str, str]] = []
        run_ids: list[str] = []
        web_evidence: list[dict[str, Any]] = []
        applied_web_resolutions: list[dict[str, Any]] = []
        for result in batch_results:
            run_ids.extend(str(value) for value in result.get("run_ids", [result["run_id"]]))
            rejected_segments.extend(result["output"].get("rejected_segments", []))
            web_evidence.extend(result["output"].get("web_evidence", []))
            applied_web_resolutions.extend(result["output"].get("applied_web_resolutions", []))
            applied_web_resolutions.extend(result["output"].get("context_entity_resolutions", []))
            for item in result["output"]["segments"]:
                segment_id = str(item["segment_id"])
                corrected_by_id[segment_id] = str(item["corrected_text"])
                if item["decision"] == "changed":
                    changed_by_id[segment_id] = list(item["changes"])

        expected_ids = [str(segment["id"]) for segment in source_segments]
        if set(corrected_by_id) != set(expected_ids):
            raise RuntimeError("Transcript cleanup did not return every source segment")
        corrected_segments = [
            {**segment, "text": corrected_by_id[str(segment["id"])]} for segment in source_segments
        ]
        last_result = batch_results[-1]
        model = str(last_result["model"])
        provider = str(last_result["provider"])
        transcript_dir = self.data_root / "transcripts"
        transcript_dir.mkdir(parents=True, exist_ok=True)
        output_path = transcript_dir / f"{episode_id}.{uuid.uuid4().hex}.ai-corrected.md"
        markdown_segments = [
            TranscriptSegment.model_validate(
                {
                    "start_seconds": segment["start_seconds"],
                    "end_seconds": segment["end_seconds"],
                    "speaker": segment.get("speaker"),
                    "confidence": segment.get("confidence"),
                    "text": segment["text"],
                }
            )
            for segment in corrected_segments
        ]
        markdown = render_faithful_markdown(
            str(episode["title"]),
            markdown_segments,
            revision_label="AI 忠实校订稿（待人工终校）",
        )
        temporary_path = output_path.with_suffix(".tmp")
        temporary_path.write_text(markdown, encoding="utf-8")
        temporary_path.replace(output_path)
        _, sections = parse_markdown_sections(markdown)
        timed_sentences = build_timed_transcript_sentences(
            sections, corrected_segments, word_timestamps=self.transcript_words(episode_id)
        )
        corrected_chunks = [
            PublishedTranscriptChunk(
                position=chunk.position,
                start_seconds=chunk.start_seconds,
                end_seconds=chunk.end_seconds,
                speaker=chunk.speaker,
                text=chunk.text,
                content_fingerprint=chunk.content_fingerprint,
                index_version=CORRECTED_INDEX_VERSION,
            )
            for chunk in build_corrected_chunks(timed_sentences)
        ]
        if not corrected_chunks:
            output_path.unlink(missing_ok=True)
            raise RuntimeError("AI corrected transcript indexing produced no evidence chunks")
        self.transcript_publication.publish_corrected_projection(
            episode_id,
            artifact=PublishedArtifact(
                kind="transcript_corrected_ai",
                path=output_path,
                sha256=self.source_digest(output_path),
                size_bytes=output_path.stat().st_size,
                model_or_tool_version=f"{provider}:{model}",
            ),
            corrected_chunks=corrected_chunks,
        )
        preview = [
            {
                "segment_id": segment_id,
                "changes": changes,
                "corrected_text": corrected_by_id[segment_id],
            }
            for segment_id, changes in list(changed_by_id.items())[:12]
        ]
        return {
            "status": "SUCCEEDED",
            "task": "transcript.cleanup",
            "run_ids": run_ids,
            "batch_count": len(batches),
            "reused_batch_count": sum(1 for result in batch_results if result.get("reused")),
            "provider": provider,
            "model": model,
            "prompt_version": self.get_prompt("transcript.cleanup").version,
            "artifact_kind": "transcript_corrected_ai",
            "artifact_sha256": self.source_digest(output_path),
            "total_segments": len(source_segments),
            "changed_segments": len(changed_by_id),
            "rejected_segments": rejected_segments,
            "web_evidence": web_evidence,
            "applied_web_resolutions": applied_web_resolutions,
            "preview": preview,
        }
