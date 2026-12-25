"""Application service for episode knowledge generation and map/reduce reuse."""

from __future__ import annotations

import hashlib
import json
import os
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from podcast_news_lab.db import Database
from podcast_news_lab.episodes.knowledge import extract_outline, knowledge_content_sections
from podcast_news_lab.episodes.knowledge_chapters import (
    chapter_nodes,
    source_time_anchors,
    source_transcript_anchors,
    transcript_anchors,
    validate_chapter_identity,
)
from podcast_news_lab.episodes.knowledge_spine_service import EditorialSpineKnowledgeGeneration
from podcast_news_lab.knowledge_pipeline import (
    KNOWLEDGE_MAP_CHUNK_MAX_CHARS,
    KnowledgeMapChunk,
    aggregate_knowledge_map_outputs,
    build_knowledge_map_chunks,
    validate_knowledge_map_output,
    validate_knowledge_reduce_output,
)

GEMINI_SINGLE_REQUEST_MAX_CHARS = 800_000


def _gemini_single_request_limit() -> int:
    """Read the Gemini-only budget without letting bad config break generation."""

    raw = os.environ.get("PNLAB_GEMINI_SINGLE_REQUEST_MAX_CHARS")
    if raw is None:
        return GEMINI_SINGLE_REQUEST_MAX_CHARS
    try:
        value = int(raw)
    except ValueError:
        return GEMINI_SINGLE_REQUEST_MAX_CHARS
    return value if value > 0 else GEMINI_SINGLE_REQUEST_MAX_CHARS


class EpisodeKnowledgeConflict(ValueError):
    """The episode cannot produce a knowledge result in its current state."""

    status_code = 409


class EpisodeKnowledgeTooLarge(EpisodeKnowledgeConflict):
    """The requested episode exceeds the safe single-request boundary."""

    status_code = 413


class EpisodeKnowledgeService:
    def __init__(
        self,
        database: Database,
        data_root: Path,
        *,
        episode_loader: Callable[[int], Mapping[str, Any]],
        corrected_path: Callable[[int], Path],
        configured_provider: Callable[[int | None], tuple[Any, Mapping[str, Any], str]],
        get_prompt: Callable[[str], Any],
        run_ai: Callable[..., dict[str, Any]],
        detect_language: Callable[[list[str]], str],
        language_instructions: Callable[[str], str],
        plain_text: Callable[[str], str],
        transcript_segments: Callable[[int], list[dict[str, Any]]],
        map_chunk_max_chars: Callable[[], int] | None = None,
        reusable_runs: Callable[..., list[Mapping[str, Any]]] | None = None,
        single_request_max_chars: int = 160_000,
        source_evidence_anchors: bool = False,
        spine_for_gemini: bool = False,
        podcast_editorial_hint: Callable[[int], dict[str, Any] | None] | None = None,
    ) -> None:
        self.database = database
        self.data_root = data_root
        self.episode_loader = episode_loader
        self.corrected_path = corrected_path
        self.configured_provider = configured_provider
        self.get_prompt = get_prompt
        self.run_ai = run_ai
        self.detect_language = detect_language
        self.language_instructions = language_instructions
        self.plain_text = plain_text
        self.transcript_segments = transcript_segments
        self.map_chunk_max_chars = map_chunk_max_chars or (lambda: KNOWLEDGE_MAP_CHUNK_MAX_CHARS)
        self.reusable_runs = reusable_runs
        self.source_evidence_anchors = source_evidence_anchors
        self.spine_for_gemini = spine_for_gemini
        self.spine_generation = EditorialSpineKnowledgeGeneration(
            get_prompt=get_prompt,
            run_ai=run_ai,
            reusable_runs=reusable_runs,
            language_instructions=language_instructions,
            plain_text=plain_text,
            podcast_editorial_hint=podcast_editorial_hint,
        )
        if type(single_request_max_chars) is not int or single_request_max_chars <= 0:
            raise ValueError("Single-request knowledge limit must be a positive integer")
        self.single_request_max_chars = single_request_max_chars

    def _reusable_map_run(
        self,
        *,
        episode_id: int,
        provider: Mapping[str, Any],
        prompt_version: str,
        system: str,
        user: str,
        chunk: KnowledgeMapChunk,
        chunk_count: int,
    ) -> dict[str, Any] | None:
        input_sha256 = hashlib.sha256(f"{system}\n\n{user}".encode()).hexdigest()
        with self.database.connect() as connection:
            rows = connection.execute(
                """
                SELECT id, provider_name, model, output_json, citations_json
                FROM ai_runs
                WHERE task='knowledge.map' AND episode_id=? AND provider_id=?
                  AND provider_name=? AND base_url=? AND api_mode=? AND reasoning_effort=?
                  AND prompt_version=? AND model=? AND input_sha256=?
                  AND status='SUCCEEDED'
                ORDER BY finished_at DESC, started_at DESC
                """,
                (
                    episode_id,
                    provider["id"],
                    provider["provider_name"],
                    provider["base_url"],
                    provider["api_mode"],
                    provider["reasoning_effort"],
                    prompt_version,
                    provider["model"],
                    input_sha256,
                ),
            ).fetchall()
        for row in rows:
            try:
                citations = json.loads(str(row["citations_json"] or "[]"))
                metadata = citations[0] if citations and isinstance(citations[0], dict) else {}
                if int(metadata.get("chunk_index")) != chunk.index:
                    continue
                if int(metadata.get("chunk_count")) != chunk_count:
                    continue
                output = json.loads(str(row["output_json"] or "{}"))
                output = validate_chapter_identity(
                    validate_knowledge_map_output(output), require_three_level=True
                )
            except (TypeError, ValueError, KeyError, json.JSONDecodeError):
                continue
            return {
                "run_id": str(row["id"]),
                "provider": str(row["provider_name"]),
                "model": str(row["model"]),
                "output": output,
                "reused": True,
                "latency_ms": 0,
            }
        return None

    def _map_reduce(
        self,
        episode_id: int,
        *,
        episode: Mapping[str, Any],
        transcript: str,
        sections: list[dict[str, Any]],
        outline: list[dict[str, Any]],
        transcript_language: str,
        provider_id: int | None,
    ) -> dict[str, Any]:
        content_sections = knowledge_content_sections(sections)
        if not content_sections:
            raise EpisodeKnowledgeConflict("逐字稿没有可供摘要的正文内容。")
        map_chunk_max_chars = int(self.map_chunk_max_chars())
        chunks = build_knowledge_map_chunks(
            sections,
            outline,
            max_chars=map_chunk_max_chars,
        )
        if not chunks:
            raise EpisodeKnowledgeConflict("逐字稿没有可供摘要的正文内容。")
        _, provider, _ = self.configured_provider(provider_id)
        required_sections = [str(section["title"]) for section in content_sections]
        base_scope = {
            "mode": "map_reduce",
            "section_count": len(content_sections),
            "sent_character_count": len(transcript),
            "full_transcript_sent": False,
            "coverage_mode": "whole_episode_from_map_results",
            "required_sections": required_sections,
            "map_chunk_count": len(chunks),
            "map_chunk_max_chars": map_chunk_max_chars,
        }
        base_meta = {
            "episode_id": episode_id,
            "title": episode["title"],
            "podcast": episode["podcast_title"],
            "podcast_author": episode["podcast_author"],
            "show_notes": self.plain_text(str(episode["description"] or ""))[:8000],
            "transcript_language": transcript_language,
            "duration_seconds": episode["duration_seconds"],
            "corrected_sha256": self._sha256_file(self.corrected_path(episode_id)),
            "heading_timestamps": [
                {"title": item["title"], "start_seconds": item["start_seconds"]} for item in outline
            ],
            "knowledge_scope": base_scope,
        }
        map_prompt = self.get_prompt("episode.knowledge.map")
        segments = self.transcript_segments(episode_id)

        def map_one(chunk: KnowledgeMapChunk) -> dict[str, Any]:
            chunk_payload = chunk.as_payload(count=len(chunks))
            map_meta = {
                **base_meta,
                "heading_timestamps": [
                    {"title": section["section_title"], "start_seconds": section["start_seconds"]}
                    for section in chunk.sections
                ],
                "transcript_anchors": transcript_anchors(segments, chunk.text),
                "knowledge_scope": {
                    **base_scope,
                    "phase": "map",
                    "chunk_index": chunk.index,
                },
            }
            prompt = map_prompt.render(
                source_meta_json=json.dumps(map_meta, ensure_ascii=False),
                language_instructions=self.language_instructions(transcript_language),
                chunk_json=json.dumps(chunk_payload, ensure_ascii=False),
            )
            reused = self._reusable_map_run(
                episode_id=episode_id,
                provider=provider,
                prompt_version=map_prompt.version,
                system=prompt.system,
                user=prompt.user,
                chunk=chunk,
                chunk_count=len(chunks),
            )
            if reused is not None:
                return reused
            return self.run_ai(
                task="knowledge.map",
                system=prompt.system,
                user=prompt.user,
                episode_id=episode_id,
                citations=[
                    {
                        "phase": "map",
                        "chunk_index": chunk.index,
                        "chunk_count": len(chunks),
                        "section_titles": [item["section_title"] for item in chunk.sections],
                        "char_count": chunk.char_count,
                    }
                ],
                json_output=True,
                provider_json_format=True,
                provider_id=provider_id,
                prompt_version=map_prompt.version,
                output_validator=lambda output: self._validate_output(output, map_meta),
            )

        try:
            requested_workers = int(os.environ.get("PNLAB_KNOWLEDGE_MAP_WORKERS", "2"))
        except ValueError:
            requested_workers = 2
        worker_count = min(2, max(1, requested_workers), len(chunks))
        with ThreadPoolExecutor(max_workers=worker_count) as executor:
            futures = [executor.submit(map_one, chunk) for chunk in chunks]
            try:
                map_results = [future.result() for future in futures]
            except Exception:
                for future in futures:
                    future.cancel()
                raise
        map_outputs = [dict(result["output"]) for result in map_results]
        map_times = {
            node["timestamp"]
            for output in map_outputs
            for _, node in chapter_nodes(output["mindmap"])
            if node.get("timestamp") is not None
        }
        map_run_ids = [str(result["run_id"]) for result in map_results]
        reduce_input = aggregate_knowledge_map_outputs(chunks, map_outputs)
        reduce_meta = {
            **base_meta,
            "knowledge_scope": {
                **base_scope,
                "phase": "reduce",
                "map_run_ids": map_run_ids,
            },
        }
        reduce_prompt = self.get_prompt("episode.knowledge.reduce").render(
            source_meta_json=json.dumps(reduce_meta, ensure_ascii=False),
            language_instructions=self.language_instructions(transcript_language),
            map_outputs_json=json.dumps(reduce_input, ensure_ascii=False),
        )
        result = self.run_ai(
            task="knowledge",
            audit_task="knowledge.reduce",
            system=reduce_prompt.system,
            user=reduce_prompt.user,
            episode_id=episode_id,
            citations=[reduce_meta],
            json_output=True,
            provider_json_format=True,
            provider_id=provider_id,
            prompt_version=reduce_prompt.version,
            output_validator=lambda output: validate_chapter_identity(
                validate_knowledge_reduce_output(output),
                allowed_times=map_times,
                require_three_level=True,
            ),
        )
        return result | {
            "task": "knowledge",
            "map_chunk_count": len(chunks),
            "reused_map_chunk_count": sum(
                1 for result_item in map_results if result_item.get("reused")
            ),
            "map_run_ids": map_run_ids,
            "reduce_run_id": result["run_id"],
        }

    @staticmethod
    def _sha256_file(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as handle:
            for block in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(block)
        return digest.hexdigest()

    def generate(self, episode_id: int, *, provider_id: int | None) -> dict[str, Any]:
        episode = self.episode_loader(episode_id)
        transcript_path = self.corrected_path(episode_id)
        transcript = transcript_path.read_text(encoding="utf-8")
        effective_limit = self.single_request_max_chars
        provider_profile: Mapping[str, Any] | None = None
        try:
            _, provider, _ = self.configured_provider(provider_id)
            provider_profile = provider
            provider_model = str(provider.get("model") or "").casefold()
        except Exception:
            provider_model = ""
        if "gemini" in provider_model:
            effective_limit = max(effective_limit, _gemini_single_request_limit())
        if self.spine_for_gemini and "gemini" in provider_model:
            segments = self.transcript_segments(episode_id)
            if not segments:
                raise EpisodeKnowledgeConflict("逐字稿没有可供摘要的时间片段。")
            _, sections = self._parse_sections(transcript)
            transcript_language = self.detect_language(
                [
                    str(paragraph)
                    for section in sections
                    for paragraph in section.get("paragraphs") or []
                ]
            )
            return self.spine_generation.generate(
                episode_id,
                episode=episode,
                transcript=transcript,
                transcript_language=transcript_language,
                segments=segments,
                corrected_sha256=self._sha256_file(transcript_path),
                provider=provider_profile or {},
                provider_id=provider_id,
            )
        if len(transcript) > effective_limit:
            _, sections = self._parse_sections(transcript)
            outline = extract_outline(episode_id, sections, data_root=self.data_root)
            transcript_language = self.detect_language(
                [
                    str(paragraph)
                    for section in sections
                    for paragraph in section.get("paragraphs") or []
                ]
            )
            return self._map_reduce(
                episode_id,
                episode=episode,
                transcript=transcript,
                sections=sections,
                outline=outline,
                transcript_language=transcript_language,
                provider_id=provider_id,
            )

        _, sections = self._parse_sections(transcript)
        outline = extract_outline(episode_id, sections, data_root=self.data_root)
        transcript_language = self.detect_language(
            [
                str(paragraph)
                for section in sections
                for paragraph in section.get("paragraphs") or []
            ]
        )
        content_sections = knowledge_content_sections(sections)
        if not content_sections:
            raise EpisodeKnowledgeConflict("逐字稿没有可供摘要的正文内容。")
        source_meta = {
            "episode_id": episode_id,
            "title": episode["title"],
            "podcast": episode["podcast_title"],
            "podcast_author": episode["podcast_author"],
            "show_notes": self.plain_text(str(episode["description"] or ""))[:8000],
            "transcript_language": transcript_language,
            "duration_seconds": episode["duration_seconds"],
            "corrected_sha256": self._sha256_file(transcript_path),
            "heading_timestamps": [
                {"title": item["title"], "start_seconds": item["start_seconds"]} for item in outline
            ],
            "transcript_anchors": (
                source_transcript_anchors(self.transcript_segments(episode_id), transcript)
                if self.source_evidence_anchors
                else transcript_anchors(self.transcript_segments(episode_id), transcript)
            ),
            "source_time_anchors": source_time_anchors(self.transcript_segments(episode_id)),
            "knowledge_scope": {
                "mode": "full_corrected_transcript",
                "section_count": len(content_sections),
                "sent_character_count": len(transcript),
                "full_transcript_sent": True,
                "coverage_mode": "whole_episode",
                "required_sections": [str(section["title"]) for section in content_sections],
            },
        }
        prompt = self.get_prompt("episode.knowledge").render(
            source_meta_json=json.dumps(source_meta, ensure_ascii=False),
            transcript=transcript,
            language_instructions=self.language_instructions(transcript_language),
        )
        return self.run_ai(
            task="knowledge",
            system=prompt.system,
            user=prompt.user,
            episode_id=episode_id,
            citations=[source_meta],
            json_output=True,
            provider_json_format=True,
            provider_id=provider_id,
            prompt_version=prompt.version,
            output_validator=lambda output: self._validate_output(output, source_meta),
        )

    @staticmethod
    def _validate_output(output: Mapping[str, Any], meta: Mapping[str, Any]) -> dict[str, Any]:
        allowed = {
            item["start_seconds"]
            for key in ("heading_timestamps", "transcript_anchors", "source_time_anchors")
            for item in meta.get(key, [])
            if item.get("start_seconds") is not None
        }
        return validate_chapter_identity(
            validate_knowledge_map_output(output),
            allowed_times=allowed,
            require_three_level=True,
        )

    @staticmethod
    def _parse_sections(transcript: str) -> tuple[str, list[dict[str, Any]]]:
        from podcast_news_lab.transcript_text import parse_markdown_sections

        return parse_markdown_sections(transcript)
