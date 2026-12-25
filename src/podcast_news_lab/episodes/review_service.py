"""Application service for bounded, advisory episode transcript review."""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

from podcast_news_lab.transcript_text import parse_markdown_sections


class EpisodeReviewConflict(ValueError):
    """The episode has no timestamped evidence suitable for review."""

    status_code = 409


class EpisodeReviewTooLarge(EpisodeReviewConflict):
    """The review input exceeds the bounded single-request contract."""

    status_code = 413


class EpisodeReviewService:
    """Build and run a bounded review request without changing transcript files."""

    def __init__(
        self,
        *,
        episode_loader: Callable[[int], Mapping[str, Any]],
        corrected_path: Callable[[int], Path],
        extract_outline: Callable[[int, list[dict[str, Any]]], list[dict[str, Any]]],
        review_snippets: Callable[
            [int, list[dict[str, Any]], list[dict[str, Any]]], list[dict[str, Any]]
        ],
        get_prompt: Callable[[str], Any],
        run_ai: Callable[..., dict[str, Any]],
        detect_language: Callable[[list[str]], str],
        plain_text: Callable[[str], str],
        source_digest: Callable[[Path], str],
        max_chars: int = 160_000,
    ) -> None:
        self.episode_loader = episode_loader
        self.corrected_path = corrected_path
        self.extract_outline = extract_outline
        self.review_snippets = review_snippets
        self.get_prompt = get_prompt
        self.run_ai = run_ai
        self.detect_language = detect_language
        self.plain_text = plain_text
        self.source_digest = source_digest
        self.max_chars = max_chars

    def generate(self, episode_id: int, *, provider_id: int | None) -> dict[str, Any]:
        episode = self.episode_loader(episode_id)
        transcript_path = self.corrected_path(episode_id)
        transcript = transcript_path.read_text(encoding="utf-8")
        if len(transcript) > self.max_chars:
            raise EpisodeReviewTooLarge(
                "Transcript is too long for one safe request; chunked generation is required"
            )

        _, sections = parse_markdown_sections(transcript)
        outline = self.extract_outline(episode_id, sections)
        transcript_language = self.detect_language(
            [
                str(paragraph)
                for section in sections
                for paragraph in section.get("paragraphs") or []
            ]
        )
        source_meta = {
            "episode_id": episode_id,
            "title": episode["title"],
            "podcast": episode["podcast_title"],
            "podcast_author": episode["podcast_author"],
            "show_notes": self.plain_text(str(episode["description"] or ""))[:8000],
            "transcript_language": transcript_language,
            "duration_seconds": episode["duration_seconds"],
            "corrected_sha256": self.source_digest(transcript_path),
            "heading_timestamps": [
                {"title": item["title"], "start_seconds": item["start_seconds"]} for item in outline
            ],
        }
        snippets = self.review_snippets(episode_id, sections, outline)
        if not snippets:
            raise EpisodeReviewConflict("No timestamped transcript snippets are available")
        source_meta["review_scope"] = {
            "mode": "bounded_high_risk_snippets",
            "snippet_count": len(snippets),
            "sent_character_count": sum(
                len(str(item["corrected_excerpt"])) + len(str(item["raw_asr_excerpt"]))
                for item in snippets
            ),
            "full_transcript_sent": False,
        }
        prompt = self.get_prompt("transcript.review").render(
            source_meta_json=json.dumps(source_meta, ensure_ascii=False),
            snippets_json=json.dumps(snippets, ensure_ascii=False),
        )
        return self.run_ai(
            task="review",
            system=prompt.system,
            user=prompt.user,
            episode_id=episode_id,
            citations=[source_meta],
            json_output=True,
            provider_json_format=False,
            provider_id=provider_id,
            prompt_version=prompt.version,
        )
