"""Application service for bounded, audited whole-episode translations."""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.episodes.translation_mindmap import (
    complete_mindmap,
    mindmap_nodes,
    translated_node_tree,
)
from podcast_news_lab.episodes.translation_output import translated_fields
from podcast_news_lab.episodes.translation_repair import repair_mindmap_labels

EPISODE_TRANSLATION_LANGUAGES: dict[str, dict[str, str]] = {
    "en": {"label": "English", "short_code": "EN", "task": "episode_translation_en"},
    "zh-Hans": {
        "label": "简体中文",
        "short_code": "简",
        "task": "episode_translation_zh_hans",
    },
    "zh-Hant": {
        "label": "繁體中文",
        "short_code": "繁",
        "task": "episode_translation_zh_hant",
    },
    "ja": {"label": "日本語", "short_code": "JP", "task": "episode_translation_ja"},
    "ko": {"label": "한국어", "short_code": "KO", "task": "episode_translation_ko"},
}


class EpisodeTranslationConflict(ValueError):
    """The episode is not ready for the requested translation operation."""

    status_code = 409


class EpisodeTranslationTooLarge(EpisodeTranslationConflict):
    """The bounded whole-episode translation payload exceeds the safe limit."""

    status_code = 413


class EpisodeTranslationService:
    def __init__(
        self,
        database: Database,
        *,
        episode_detail: Callable[..., Mapping[str, Any]],
        episode_exists: Callable[[int], Any],
        get_prompt: Callable[[str], Any],
        run_ai: Callable[..., dict[str, Any]],
        provider_profile: Callable[..., dict[str, Any]],
    ) -> None:
        self.database = database
        self.episode_detail = episode_detail
        self.episode_exists = episode_exists
        self.get_prompt = get_prompt
        self.run_ai = run_ai
        self.provider_profile = provider_profile

    def source(
        self,
        episode_id: int,
    ) -> tuple[dict[str, Any], str, dict[str, Any]]:
        detail = self.episode_detail(episode_id, include_related=False)
        knowledge_artifact = detail["ai"].get("knowledge")
        if not knowledge_artifact:
            raise EpisodeTranslationConflict("请先完成本集 AI 知识处理，再开始整集翻译。")
        sentences = [
            {
                "sentence_id": str(sentence["id"]),
                "start_seconds": sentence["start_seconds"],
                "speaker": sentence.get("speaker"),
                "text": sentence["text"],
            }
            for sentence in detail["sentences"]
            if str(sentence.get("text") or "").strip()
        ]
        if not sentences:
            raise EpisodeTranslationConflict("本集没有可翻译的逐字稿句子。")
        knowledge = dict(knowledge_artifact.get("output") or {})
        source_payload = {
            "episode": {
                "title": detail["title"],
                "podcast_title": detail["episode"]["podcast_title"],
            },
            "knowledge": {
                "summary": knowledge.get("summary") or "",
                "takeaways": knowledge.get("takeaways") or [],
                "outline": knowledge.get("outline") or [],
                "mindmap": knowledge.get("mindmap") or {"name": detail["title"], "children": []},
                "keywords": knowledge.get("keywords") or [],
                "highlights": knowledge.get("highlights") or [],
                "qa": knowledge.get("qa") or [],
            },
            "transcript": sentences,
        }
        source_payload_json = json.dumps(source_payload, ensure_ascii=False, separators=(",", ":"))
        if len(source_payload_json) > 160_000:
            raise EpisodeTranslationTooLarge(
                "本集内容超过单次整集翻译的安全上下文上限，当前不会拆成无上下文的小段发送。",
            )
        source_meta = {
            "episode_id": episode_id,
            "corrected_sha256": detail["quality"]["corrected_sha256"],
            "knowledge_run_id": knowledge_artifact["run_id"],
            "sentence_count": len(sentences),
            "sent_character_count": len(source_payload_json),
            "translation_scope": "knowledge_and_complete_transcript_without_shownotes",
        }
        return source_payload, source_payload_json, source_meta

    @staticmethod
    def validate_output(
        output: dict[str, Any],
        *,
        language_code: str,
        language_label: str,
        source: Mapping[str, Any],
    ) -> dict[str, Any]:
        fields = translated_fields(output, source, language_code)
        source_tree = source["knowledge"].get("mindmap") or {"name": "", "children": []}
        translated_tree = (
            translated_node_tree(source_tree, output["mindmap_nodes"], language_code)
            if "mindmap_nodes" in output
            else output.get("mindmap")
        )
        if not complete_mindmap(source_tree, translated_tree, language_code):
            raise ValueError("Translation mindmap is incomplete; retry the translation")
        # Normalize legacy mixed leaves while keeping source metadata authoritative.
        tree = translated_node_tree(source_tree, mindmap_nodes(translated_tree), language_code)
        return {
            "language_code": language_code,
            "language_label": language_label,
            **fields,
            "mindmap": tree,
        }

    def list_runs(self, episode_id: int) -> list[dict[str, Any]]:
        self.episode_exists(episode_id)
        stale_before = (datetime.now(UTC) - timedelta(minutes=10)).isoformat()
        with self.database.connect() as connection:
            connection.execute(
                """
                UPDATE ai_runs SET status='FAILED', finished_at=?,
                    error_message='Translation lease expired before completion'
                WHERE episode_id=? AND task LIKE 'episode_translation_%'
                    AND status='RUNNING' AND started_at < ?
                """,
                (now_iso(), episode_id, stale_before),
            )
            rows = {
                config["task"]: connection.execute(
                    """
                    SELECT * FROM ai_runs WHERE episode_id=? AND task=?
                    ORDER BY started_at DESC LIMIT 1
                    """,
                    (episode_id, config["task"]),
                ).fetchone()
                for config in EPISODE_TRANSLATION_LANGUAGES.values()
            }
        payload = []
        try:
            current_source, _, _ = self.source(episode_id)
        except EpisodeTranslationConflict:
            current_source = None
        for language_code, config in EPISODE_TRANSLATION_LANGUAGES.items():
            row = rows[config["task"]]
            item: dict[str, Any] = {
                "language_code": language_code,
                "language_label": config["label"],
                "short_code": config["short_code"],
                "status": "MISSING",
            }
            if row is not None:
                item |= {
                    "status": row["status"],
                    "run_id": row["id"],
                    "provider_id": row["provider_id"],
                    "provider": row["provider_name"],
                    "model": row["model"],
                    "prompt_version": row["prompt_version"],
                    "created_at": row["started_at"],
                    "latency_ms": row["latency_ms"],
                    "error_message": row["error_message"],
                }
                if row["status"] == "SUCCEEDED":
                    item["output"] = json.loads(row["output_json"] or "{}")
                    if current_source:
                        try:
                            self.validate_output(
                                item["output"],
                                source=current_source,
                                language_code=language_code,
                                language_label=config["label"],
                            )
                            item["needs_retry"] = False
                        except ValueError:
                            item["needs_retry"] = True
            payload.append(item)
        return payload

    def translate(
        self,
        episode_id: int,
        *,
        language_code: str,
        provider_id: int | None,
    ) -> dict[str, Any]:
        language = EPISODE_TRANSLATION_LANGUAGES[language_code]
        source, source_payload_json, source_meta = self.source(episode_id)
        provider_id = provider_id if provider_id is not None else self.provider_profile()["id"]
        source_meta["translation_request_id"] = uuid.uuid4().hex
        prompt = self.get_prompt("episode.translate").render(
            language_code=language_code,
            language_label=language["label"],
            source_payload_json=source_payload_json,
            mindmap_nodes_json=json.dumps(
                mindmap_nodes(source["knowledge"]["mindmap"]), ensure_ascii=False
            ),
        )

        def validate_and_repair(output: dict[str, Any]) -> dict[str, Any]:
            # Do not buy a mindmap repair if the returned transcript or knowledge
            # already fails coverage. Never fill missing translations with source.
            translated_fields(output, source, language_code)
            completed = repair_mindmap_labels(
                output,
                source=source,
                source_json=source_payload_json,
                language_code=language_code,
                language_label=language["label"],
                episode_id=episode_id,
                provider_id=provider_id,
                source_meta=source_meta,
                get_prompt=self.get_prompt,
                run_ai=self.run_ai,
            )
            return self.validate_output(
                completed,
                language_code=language_code,
                language_label=language["label"],
                source=source,
            )

        result = self.run_ai(
            task=language["task"],
            system=prompt.system,
            user=prompt.user,
            episode_id=episode_id,
            citations=[source_meta],
            json_output=True,
            provider_json_format=True,
            provider_id=provider_id,
            prompt_version=prompt.version,
            output_validator=validate_and_repair,
        )
        return {
            "language_code": language_code,
            "language_label": language["label"],
            "short_code": language["short_code"],
            "status": "SUCCEEDED",
            **result,
        }
