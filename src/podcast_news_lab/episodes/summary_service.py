"""Opt-in two-stage episode summary generation."""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from podcast_news_lab.episodes.knowledge import knowledge_content_sections
from podcast_news_lab.episodes.summary_contract import (
    DEFAULT_SUMMARY_PROFILE,
    SUMMARY_MODES,
    SUMMARY_PLAN_VERSION,
    SUMMARY_PROFILES,
    SUMMARY_RENDER_VERSION,
    SUMMARY_TOPIC_COMPOSE_VERSIONS,
    SUMMARY_TOPIC_SEGMENT_VERSION,
    TOPIC_ROUTE_SUMMARY_PROFILE,
    validate_summary_plan,
    validate_summary_render_output,
)
from podcast_news_lab.episodes.summary_topics import (
    group_sources,
    source_catalog,
    validate_partition,
)
from podcast_news_lab.transcript_text import parse_markdown_sections


class EpisodeSummaryConflict(ValueError):
    """The episode cannot produce a summary in its current state."""

    status_code = 409


class EpisodeSummaryTooLarge(EpisodeSummaryConflict):
    """The transcript exceeds the summary-only single-request boundary."""

    status_code = 413


def infer_summary_mode(
    *, title: str, duration_seconds: float | int | None, language: str, section_titles: list[str]
) -> str:
    """Choose a conservative editorial shape; callers may explicitly override it."""

    if language == "en":
        return "english_interview"
    duration = float(duration_seconds or 0)
    if duration <= 20 * 60:
        return (
            "feature_lead"
            if re.search(r"为什么|为何|如何|\bwhy\b|\bhow\b", title, re.I)
            else "daily_digest"
        )
    history_marker = re.search(r"历史|发展史|生涯|传记|三十年|回顾", title)
    if duration >= 90 * 60 and history_marker:
        return "narrative_history"
    if len(section_titles) >= 5 and history_marker:
        return "narrative_history"
    return "single_thesis"


class EpisodeSummaryService:
    """Generate a candidate summary while leaving published knowledge untouched."""

    def __init__(
        self,
        *,
        episode_loader: Callable[[int], Mapping[str, Any]],
        corrected_path: Callable[[int], Path],
        configured_provider: Callable[[int | None], tuple[Any, Mapping[str, Any], str]],
        get_prompt: Callable[..., Any],
        run_ai: Callable[..., dict[str, Any]],
        detect_language: Callable[[list[str]], str],
        plain_text: Callable[[str], str],
        source_digest: Callable[[Path], str],
        reusable_runs: Callable[..., list[Mapping[str, Any]]] | None = None,
        max_chars: int = 160_000,
    ) -> None:
        self.episode_loader = episode_loader
        self.corrected_path = corrected_path
        self.configured_provider = configured_provider
        self.get_prompt = get_prompt
        self.run_ai = run_ai
        self.detect_language = detect_language
        self.plain_text = plain_text
        self.source_digest = source_digest
        self.reusable_runs = reusable_runs
        self.max_chars = max_chars

    @staticmethod
    def _input_hash(system: str, user: str) -> str:
        return hashlib.sha256(f"{system}\n\n{user}".encode()).hexdigest()

    @staticmethod
    def _row_value(row: Mapping[str, Any], key: str, default: Any = None) -> Any:
        try:
            return row[key]
        except (KeyError, IndexError):
            return default

    def _reuse(
        self,
        *,
        task: str,
        episode_id: int,
        provider: Mapping[str, Any],
        prompt_version: str,
        system: str,
        user: str,
        validator: Callable[[Any], dict[str, Any]],
    ) -> dict[str, Any] | None:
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
        except Exception:  # noqa: BLE001 - cache lookup must not block generation
            return None
        for candidate in candidates:
            try:
                raw = candidate.get("output_json")
                output = raw if isinstance(raw, Mapping) else json.loads(str(raw or "{}"))
                normalized = validator(output)
                return {
                    "run_id": str(candidate["id"]),
                    "output": normalized,
                    "provider": str(
                        candidate.get("provider_name") or provider.get("provider_name")
                    ),
                    "model": str(candidate.get("model") or provider.get("model")),
                    "prompt_version": prompt_version,
                    "reused": True,
                    "latency_ms": 0,
                }
            except (KeyError, TypeError, ValueError, json.JSONDecodeError):
                continue
        return None

    def _source_meta(
        self,
        episode_id: int,
        episode: Mapping[str, Any],
        transcript: str,
        transcript_path: Path,
        mode: str,
        language: str,
        section_titles: list[str],
        profile: str,
    ) -> dict[str, Any]:
        return {
            "episode_id": episode_id,
            "title": str(episode["title"]),
            "podcast": str(episode["podcast_title"]),
            "podcast_author": str(self._row_value(episode, "podcast_author") or ""),
            "show_notes": self.plain_text(
                str(self._row_value(episode, "description") or "")
            )[:8000],
            "duration_seconds": self._row_value(episode, "duration_seconds"),
            "transcript_language": language,
            "language": "en" if language == "en" else "zh",
            "summary_mode": mode,
            "summary_candidate": True,
            "summary_profile_version": profile,
            "corrected_sha256": self.source_digest(transcript_path),
            "knowledge_scope": {
                "mode": "summary_only",
                "full_transcript_sent": True,
                "sent_character_count": len(transcript),
                "section_count": len(section_titles),
                "section_titles": section_titles,
            },
        }

    def generate(
        self,
        episode_id: int,
        *,
        provider_id: int | None,
        summary_mode: str | None = None,
        summary_profile: str | None = None,
    ) -> dict[str, Any]:
        episode = self.episode_loader(episode_id)
        transcript_path = self.corrected_path(episode_id)
        transcript = transcript_path.read_text(encoding="utf-8")
        if len(transcript) > self.max_chars:
            raise EpisodeSummaryTooLarge(
                "Transcript is too long for the summary-only single-request boundary"
            )
        _, sections = parse_markdown_sections(transcript)
        content_sections = knowledge_content_sections(sections)
        if not content_sections:
            raise EpisodeSummaryConflict("逐字稿没有可供摘要的正文内容。")
        paragraphs = [
            str(paragraph)
            for section in content_sections
            for paragraph in section.get("paragraphs") or []
        ]
        detected = self.detect_language(paragraphs)
        language = "en" if detected == "en" else "zh"
        section_titles = [str(section.get("title") or "") for section in content_sections]
        mode = summary_mode or infer_summary_mode(
            title=str(episode["title"]),
            duration_seconds=self._row_value(episode, "duration_seconds"),
            language=language,
            section_titles=section_titles,
        )
        if mode not in SUMMARY_MODES:
            raise EpisodeSummaryConflict(f"Unsupported summary mode: {mode}")
        profile = summary_profile or DEFAULT_SUMMARY_PROFILE
        if profile not in SUMMARY_PROFILES:
            raise EpisodeSummaryConflict(f"Unsupported summary profile: {profile}")
        _, provider, _ = self.configured_provider(provider_id)
        metadata = self._source_meta(
            episode_id,
            episode,
            transcript,
            transcript_path,
            mode,
            language,
            section_titles,
            profile,
        )
        plan_definition = self.get_prompt("episode.summary.plan", SUMMARY_PLAN_VERSION)
        plan_prompt = plan_definition.render(
            source_meta_json=json.dumps(metadata, ensure_ascii=False), transcript=transcript
        )
        plan_result = self._reuse(
            task="summary.plan",
            episode_id=episode_id,
            provider=provider,
            prompt_version=plan_prompt.version,
            system=plan_prompt.system,
            user=plan_prompt.user,
            validator=validate_summary_plan,
        )
        if plan_result is None:
            plan_result = self.run_ai(
                task="summary.plan",
                system=plan_prompt.system,
                user=plan_prompt.user,
                episode_id=episode_id,
                citations=[{**metadata, "stage": "summary.plan"}],
                json_output=True,
                provider_json_format=True,
                provider_id=provider_id,
                prompt_version=plan_prompt.version,
                output_validator=validate_summary_plan,
            )
        locked_plan = validate_summary_plan(plan_result["output"])
        render_meta = {
            **metadata,
            "knowledge_scope": {**metadata["knowledge_scope"], "stage": "summary.render"},
        }
        render_definition = self.get_prompt("episode.summary.render", SUMMARY_RENDER_VERSION)
        render_prompt = render_definition.render(
            source_meta_json=json.dumps(render_meta, ensure_ascii=False),
            summary_plan_json=json.dumps(locked_plan, ensure_ascii=False),
            transcript=transcript,
        )
        def render_validator(output: Any) -> dict[str, str]:
            return validate_summary_render_output(output, render_meta)

        render_result = self._reuse(
            task="summary.render",
            episode_id=episode_id,
            provider=provider,
            prompt_version=render_prompt.version,
            system=render_prompt.system,
            user=render_prompt.user,
            validator=render_validator,
        )
        if render_result is None:
            render_result = self.run_ai(
                task="summary.render",
                system=render_prompt.system,
                user=render_prompt.user,
                episode_id=episode_id,
                citations=[
                    {
                        **render_meta,
                        "stage": "summary.render",
                        "summary_plan_run_id": plan_result["run_id"],
                    }
                ],
                json_output=True,
                provider_json_format=True,
                provider_id=provider_id,
                prompt_version=render_prompt.version,
                output_validator=render_validator,
            )
        output = validate_summary_render_output(render_result["output"], render_meta)
        if profile == TOPIC_ROUTE_SUMMARY_PROFILE:
            catalog = source_catalog(transcript)
            segment_definition = self.get_prompt(
                "episode.summary.segment", SUMMARY_TOPIC_SEGMENT_VERSION
            )
            segment_prompt = segment_definition.render(
                source_meta_json=json.dumps(metadata, ensure_ascii=False),
                source_catalog_json=json.dumps(catalog, ensure_ascii=False),
            )

            def segment_validator(value: Any) -> dict[str, Any]:
                return validate_partition(value, catalog)

            segment_result = self._reuse(
                task="summary.segment",
                episode_id=episode_id,
                provider=provider,
                prompt_version=segment_prompt.version,
                system=segment_prompt.system,
                user=segment_prompt.user,
                validator=segment_validator,
            )
            if segment_result is None:
                segment_result = self.run_ai(
                    task="summary.segment",
                    system=segment_prompt.system,
                    user=segment_prompt.user,
                    episode_id=episode_id,
                    citations=[{**metadata, "stage": "summary.segment"}],
                    json_output=True,
                    provider_json_format=True,
                    provider_id=provider_id,
                    prompt_version=segment_prompt.version,
                    output_validator=segment_validator,
                )
            partition = validate_partition(segment_result["output"], catalog)
            grouped = group_sources(partition, catalog)
            compose_version = SUMMARY_TOPIC_COMPOSE_VERSIONS[mode]
            compose_definition = self.get_prompt("episode.summary.compose", compose_version)
            compose_prompt = compose_definition.render(
                source_meta_json=json.dumps(metadata, ensure_ascii=False),
                draft_summary=output["summary"],
                grouped_source_json=json.dumps(grouped, ensure_ascii=False),
            )

            def compose_validator(value: Any) -> dict[str, str]:
                return validate_summary_render_output(value, render_meta)

            compose_result = self._reuse(
                task="summary.compose",
                episode_id=episode_id,
                provider=provider,
                prompt_version=compose_prompt.version,
                system=compose_prompt.system,
                user=compose_prompt.user,
                validator=compose_validator,
            )
            if compose_result is None:
                compose_result = self.run_ai(
                    task="summary.compose",
                    system=compose_prompt.system,
                    user=compose_prompt.user,
                    episode_id=episode_id,
                    citations=[
                        {
                            **metadata,
                            "stage": "summary.compose",
                            "summary_plan_run_id": plan_result["run_id"],
                            "summary_render_run_id": render_result["run_id"],
                            "summary_segment_run_id": segment_result["run_id"],
                        }
                    ],
                    json_output=True,
                    provider_json_format=True,
                    provider_id=provider_id,
                    prompt_version=compose_prompt.version,
                    output_validator=compose_validator,
                )
            output = validate_summary_render_output(compose_result["output"], render_meta)
            return {
                **compose_result,
                "task": "summary_preview",
                "output": output,
                "summary_mode": mode,
                "summary_profile": profile,
                "summary_plan_run_id": plan_result["run_id"],
                "summary_render_run_id": render_result["run_id"],
                "summary_segment_run_id": segment_result["run_id"],
                "summary_compose_run_id": compose_result["run_id"],
                "prompt_versions": {
                    "plan": plan_prompt.version,
                    "render": render_prompt.version,
                    "segment": segment_prompt.version,
                    "compose": compose_prompt.version,
                },
                "source_sha256": metadata["corrected_sha256"],
                "summary_candidate": True,
            }
        return {
            **render_result,
            "task": "summary_preview",
            "output": output,
            "summary_mode": mode,
            "summary_profile": profile,
            "summary_plan_run_id": plan_result["run_id"],
            "summary_render_run_id": render_result["run_id"],
            "prompt_versions": {
                "plan": plan_prompt.version,
                "render": render_prompt.version,
            },
            "source_sha256": metadata["corrected_sha256"],
            "summary_candidate": True,
        }
