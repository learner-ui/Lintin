"""Application service for episode detail and related-episode projections."""

from __future__ import annotations

import hashlib
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from podcast_news_lab.accounts.actor import current_actor, without_owner
from podcast_news_lab.accounts.visibility import public_episode_sql, visible_episode_sql
from podcast_news_lab.episodes.detail_projection_cache import (
    CachedEpisodeContent,
    EpisodeDetailProjectionCache,
    episode_core_signature,
    query_episode_db_content_signature,
)
from podcast_news_lab.episodes.knowledge_chapters import project_knowledge_chapters
from podcast_news_lab.episodes.related_store import EpisodeRelatedStore
from podcast_news_lab.episodes.speaker_identity import resolve_speaker_names
from podcast_news_lab.sqlite_watermark import file_stat_token, sqlite_mutation_token

# Sentinel for ``get(access_gate=…)``: the instance gate by default, an explicit None
# only for callers that already authorized a free read (published public samples).
_INHERIT_GATE = object()
_UNSET = object()


class EpisodeNotFoundError(LookupError):
    """Raised when a requested episode is not present in the library."""


class EpisodeDetailService:
    """Build the read model used by the episode workspace and related route.

    The service owns the read-side SQL and projection decisions. Filesystem,
    AI-run, transcript, and ranking behavior arrive through explicit callback
    ports so this module does not depend on FastAPI or provider SDKs.
    """

    def __init__(
        self,
        database: Any,
        *,
        episode_loader: Callable[[int], Mapping[str, Any]],
        speaker_name_evidence: Callable[[int], tuple[list[dict[str, Any]], str]],
        corrected_path: Callable[[int], Path | None],
        artifact_loader: Callable[[int, str], Mapping[str, Any] | None],
        latest_ai_output: Callable[[int, str], dict[str, Any] | None],
        public_ai_settings: Callable[[], Mapping[str, Any]],
        public_ai_providers: Callable[[], list[dict[str, Any]]],
        build_insights: Callable[[int, str, str, Path], Mapping[str, Any]],
        parse_markdown_sections: Callable[[str], tuple[str, list[dict[str, Any]]]],
        load_speaker_diarization: Callable[[int, str | None], dict[str, Any] | None],
        load_canonical_display_segments: Callable[[Path | None], list[dict[str, Any]]],
        load_canonical_words: Callable[[Path | None], list[dict[str, Any]]],
        build_segment_transcript_sentences: Callable[
            [list[dict[str, Any]], list[dict[str, Any]]], list[dict[str, Any]]
        ],
        build_timed_transcript_sentences: Callable[..., list[dict[str, Any]]],
        rank_related_episodes: Callable[[Mapping[str, Any], list[dict[str, Any]]], list[Any]],
        plain_text: Callable[[str], str],
        sanitize_show_notes: Callable[[str], str],
        truncate_text: Callable[[str, int], str],
        youtube_video_id: Callable[[str], str | None],
        sha256_file: Callable[[Path], str],
        access_gate: Callable[[int], tuple[bool, int]] | None = None,
        data_root: Path | None = None,
    ) -> None:
        self.database = database
        self.data_root = data_root
        self.related_store = EpisodeRelatedStore(database)
        self._projection_cache = EpisodeDetailProjectionCache()
        self.episode_loader = episode_loader
        self.speaker_name_evidence = speaker_name_evidence
        self.corrected_path = corrected_path
        self.artifact_loader = artifact_loader
        self.latest_ai_output = latest_ai_output
        self.public_ai_settings = public_ai_settings
        self.public_ai_providers = public_ai_providers
        self.build_insights = build_insights
        self.parse_markdown_sections = parse_markdown_sections
        self.load_speaker_diarization = load_speaker_diarization
        self.load_canonical_display_segments = load_canonical_display_segments
        self.load_canonical_words = load_canonical_words
        self.build_segment_transcript_sentences = build_segment_transcript_sentences
        self.build_timed_transcript_sentences = build_timed_transcript_sentences
        self.rank_related_episodes = rank_related_episodes
        self.plain_text = plain_text
        self.sanitize_show_notes = sanitize_show_notes
        self.truncate_text = truncate_text
        self.youtube_video_id = youtube_video_id
        self.sha256_file = sha256_file
        # Hosted mode: (locked, unlock cost) for the current user on a processed episode.
        self.access_gate = access_gate

    @contextmanager
    def _read_session(self) -> Iterator[None]:
        read_session = getattr(self.database, "read_session", None)
        if callable(read_session):
            with read_session():
                yield
            return
        yield

    def _episode(self, episode_id: int) -> Mapping[str, Any]:
        try:
            return self.episode_loader(episode_id)
        except EpisodeNotFoundError:
            raise
        except LookupError as exc:
            raise EpisodeNotFoundError from exc

    def _related_payload(self, episode: Mapping[str, Any]) -> list[dict[str, Any]]:
        episode_id = int(episode["id"])
        related_candidates = self.related_store.candidates(
            episode_id,
            target_podcast_id=int(episode["podcast_id"]),
        )
        related_scores = self.rank_related_episodes(
            {
                "id": episode_id,
                "podcast_id": episode["podcast_id"],
                "title": episode["title"],
                "description": episode["description"],
            },
            related_candidates,
        )
        related_by_id = {int(row["id"]): row for row in related_candidates}
        return [
            {
                **dict(related_by_id[item.episode_id]),
                "description": self.truncate_text(
                    self.plain_text(str(related_by_id[item.episode_id].get("description") or "")),
                    260,
                ),
            }
            for item in related_scores
        ]

    def related(self, episode_id: int) -> list[dict[str, Any]]:
        with self._read_session():
            return self._related_payload(self._episode(episode_id))

    def speaker_names(self, episode_id: int) -> dict[str, Any]:
        with self._read_session():
            self._episode(episode_id)
            sentences, description = self.speaker_name_evidence(episode_id)
            audio = self.artifact_loader(episode_id, "audio")
            diarization = self.load_speaker_diarization(
                episode_id,
                str(audio["sha256"] or "") if audio else None,
            )
            corrected_file = self.corrected_path(episode_id)
            sections = (
                self.parse_markdown_sections(corrected_file.read_text(encoding="utf-8"))[1]
                if corrected_file
                else []
            )
            sentences = self._transcript_sentences(
                episode_id, sections, sentences, [], diarization
            )
            return {
                "episode_id": episode_id,
                "speakers": resolve_speaker_names(sentences, description, diarization),
            }

    def transcript_context(self, episode_id: int) -> dict[str, Any]:
        """Read the same timed transcript as the Reader, without knowledge/Related work."""
        with self._read_session():
            episode = self._episode(episode_id)
            segments, _description = self.speaker_name_evidence(episode_id)
            corrected = self.corrected_path(episode_id)
            sections = (
                self.parse_markdown_sections(corrected.read_text(encoding="utf-8"))[1]
                if corrected
                else []
            )
            audio = self.artifact_loader(episode_id, "audio")
            diarization = self.load_speaker_diarization(
                episode_id, str(audio["sha256"] or "") if audio else None
            )
            return {
                "episode": dict(episode),
                "sentences": self._transcript_sentences(
                    episode_id, sections, segments, [], diarization
                ),
                "source_layer": "corrected" if corrected else "raw",
            }

    def _transcript_sentences(
        self,
        episode_id: int,
        sections: list[dict[str, Any]],
        segments: list[dict[str, Any]],
        outline: list[dict[str, Any]],
        diarization: Mapping[str, Any] | None,
        *,
        review_item: Any = _UNSET,
    ) -> list[dict[str, Any]]:
        """Share transcript-source precedence for the detail and name projections."""
        if review_item is _UNSET:
            review_item = self.artifact_loader(episode_id, "transcript_review")
        ai_corrected_item = self.artifact_loader(episode_id, "transcript_corrected_ai")
        has_ai_corrected = bool(
            ai_corrected_item
            and ai_corrected_item["status"] == "succeeded"
            and Path(str(ai_corrected_item["path"])).is_file()
        )
        canonical_artifact: Mapping[str, Any] | None = None
        canonical_loaded = False
        canonical_segments: list[dict[str, Any]] = []
        if review_item is None and not has_ai_corrected:
            canonical_artifact = self.artifact_loader(episode_id, "transcript_canonical")
            canonical_loaded = True
            canonical_segments = self.load_canonical_display_segments(
                Path(str(canonical_artifact["path"])) if canonical_artifact is not None else None
            )
        turns = list(diarization.get("turns") or []) if diarization else []
        if canonical_segments:
            return self.build_segment_transcript_sentences(canonical_segments, turns)
        if diarization and review_item is None and not has_ai_corrected:
            return self.build_segment_transcript_sentences(segments, turns)
        if not canonical_loaded:
            canonical_artifact = self.artifact_loader(episode_id, "transcript_canonical")
        words = self.load_canonical_words(
            Path(str(canonical_artifact["path"])) if canonical_artifact is not None else None
        )
        if words:
            return self.build_timed_transcript_sentences(
                sections, segments, outline, turns or None, word_timestamps=words
            )
        return self.build_timed_transcript_sentences(sections, segments, outline, turns or None)

    def get(
        self,
        episode_id: int,
        *,
        include_related: bool = True,
        access_gate: Callable[[int], tuple[bool, int]] | None | object = _INHERIT_GATE,
    ) -> dict[str, Any]:
        with self._read_session():
            payload = self._full(episode_id, include_related=include_related)
            processed = (
                payload["quality"]["has_corrected"] or payload["ai"]["knowledge"] is not None
            )
            gate = self.access_gate if access_gate is _INHERIT_GATE else access_gate
            if gate is None or not processed:
                return payload
            locked, unlock_cost = gate(episode_id)
            payload["access"] = {"locked": locked, "unlock_cost": unlock_cost}
            return _without_processed_content(payload) if locked else payload

    def _full(self, episode_id: int, *, include_related: bool) -> dict[str, Any]:
        episode = self._episode(episode_id)
        corrected_file = self.corrected_path(episode_id)
        if corrected_file is not None:
            corrected_bytes = corrected_file.read_bytes()
            corrected_digest = hashlib.sha256(corrected_bytes).hexdigest()
        else:
            corrected_bytes = b""
            corrected_digest = ""

        db_token = sqlite_mutation_token(self.database)
        ep_core = episode_core_signature(episode)
        cached_content: dict[str, Any] | None = None
        preloaded_db_bundle = None

        with self.database.connect() as connection:
            actor = current_actor()
            navigation_visible = (
                public_episode_sql("id")
                if actor.guest
                else visible_episode_sql("id", actor.user_id)
            )
            if actor.guest:
                state_row = None
                highlights_rows = []
                clips_rows = []
            else:
                state_row = connection.execute(
                    "SELECT * FROM user_episode_state WHERE user_id=? AND episode_id=?",
                    (actor.user_id, episode_id),
                ).fetchone()
                highlights_rows = connection.execute(
                    "SELECT * FROM highlights WHERE user_id=? AND episode_id=? "
                    "ORDER BY created_at DESC",
                    (actor.user_id, episode_id),
                ).fetchall()
                clips_rows = connection.execute(
                    """
                    SELECT c.*, membership.list_id, lists.name AS list_name
                    FROM clips c
                    LEFT JOIN clip_list_memberships membership ON membership.clip_id=c.id
                    LEFT JOIN user_lists lists ON lists.id=membership.list_id
                    WHERE c.user_id=? AND c.episode_id=?
                    ORDER BY c.created_at DESC
                    """,
                    (actor.user_id, episode_id),
                ).fetchall()
            previous_episode = connection.execute(
                f"""
                SELECT id, title FROM episodes
                WHERE podcast_id=?
                  AND {navigation_visible}
                  AND (published_at > ? OR (published_at = ? AND id > ?))
                ORDER BY published_at ASC, id ASC LIMIT 1
                """,
                (
                    episode["podcast_id"],
                    episode["published_at"],
                    episode["published_at"],
                    episode_id,
                ),
            ).fetchone()
            next_episode = connection.execute(
                f"""
                SELECT id, title FROM episodes
                WHERE podcast_id=?
                  AND {navigation_visible}
                  AND (published_at < ? OR (published_at = ? AND id < ?))
                ORDER BY published_at DESC, id DESC LIMIT 1
                """,
                (
                    episode["podcast_id"],
                    episode["published_at"],
                    episode["published_at"],
                    episode_id,
                ),
            ).fetchone()

            if db_token is not None and self.data_root is not None:
                cached_content, preloaded_db_bundle = self._projection_cache.get_if_valid(
                    db_token=db_token,
                    episode_id=episode_id,
                    episode_core=ep_core,
                    corrected_sha256=corrected_digest,
                    connection=connection,
                )
            if cached_content is None and preloaded_db_bundle is None:
                preloaded_db_bundle = query_episode_db_content_signature(
                    connection, episode_id
                )

        related_episodes = self._related_payload(episode) if include_related else []
        active_ai_provider = self.public_ai_settings()
        ai_settings_payload = {
            "enabled": bool(active_ai_provider["enabled"]),
            "configured": bool(active_ai_provider["has_api_key"]),
            "active_provider_id": active_ai_provider["id"],
            "providers": self.public_ai_providers(),
        }
        state_payload = (
            without_owner(state_row)
            if state_row is not None
            else {
                "episode_id": episode_id,
                "starred": 0,
                "completed": 0,
                "is_read": 0,
                "in_library": current_actor().library_default,
                "queued": 0,
                "queue_position": None,
                "list_name": None,
                "play_position_seconds": 0,
            }
        )
        highlights_payload = [without_owner(row) for row in highlights_rows]
        clips_payload = [without_owner(row) for row in clips_rows]
        navigation_payload = {
            "previous": dict(previous_episode) if previous_episode is not None else None,
            "next": dict(next_episode) if next_episode is not None else None,
        }

        if cached_content is not None:
            return {
                "episode": {
                    **dict(episode),
                    "description": cached_content["description_text"],
                    "description_html": cached_content["description_html"],
                },
                "title": cached_content["title"],
                "media": cached_content["media"],
                "transcript_markdown": cached_content["transcript_markdown"],
                "sections": cached_content["sections"],
                "segments": cached_content["segments"],
                "sentences": cached_content["sentences"],
                "speaker_diarization": cached_content["speaker_diarization"],
                "insights": cached_content["insights"],
                "artifacts": cached_content["artifacts"],
                "state": state_payload,
                "highlights": highlights_payload,
                "clips": clips_payload,
                "ai": {
                    "knowledge": cached_content["ai_knowledge"],
                    "review": cached_content["ai_review"],
                    "cleanup": cached_content["ai_cleanup"],
                    "settings": ai_settings_payload,
                },
                "navigation": navigation_payload,
                "related": related_episodes,
                "quality": cached_content["quality"],
            }

        assert preloaded_db_bundle is not None
        db_sig, segments, artifacts_rows, import_metadata, shownotes_source = preloaded_db_bundle

        if corrected_file is not None:
            markdown = corrected_bytes.decode("utf-8")
            title, sections = self.parse_markdown_sections(markdown)
            insights = dict(
                self.build_insights(
                    episode_id,
                    title or str(episode["title"]),
                    str(episode["description"] or ""),
                    corrected_file,
                )
            )
            file_sha256 = str(insights.get("source_sha256") or "") or self.sha256_file(
                corrected_file
            )
        else:
            markdown = ""
            title = str(episode["title"])
            sections = []
            description = self.plain_text(str(episode["description"] or ""))
            insights = {
                "summary": self.truncate_text(description, 420)
                if description
                else "本集尚未生成逐字稿，可以先创建快速草稿或忠实成稿。",
                "outline": [],
                "mindmap": {"name": title, "children": []},
                "keywords": [],
                "top_takeaways": [],
                "generator": "pending-transcript-placeholder-v1",
                "source_sha256": "",
            }
            file_sha256 = ""

        artifacts_by_kind = {str(row["kind"]): row for row in artifacts_rows}
        local_audio_item = self.artifact_loader(episode_id, "audio")
        audio_item = dict(local_audio_item) if local_audio_item is not None else None
        audio_file_path = (
            Path(str(local_audio_item["path"]))
            if local_audio_item is not None and local_audio_item["path"]
            else None
        )
        local_audio_available = bool(
            local_audio_item
            and local_audio_item["status"] == "succeeded"
            and audio_file_path is not None
            and audio_file_path.is_file()
        )
        remote_audio_available = bool(
            str(episode["enclosure_url"] or "").lower().startswith(("http://", "https://"))
        )
        review_item = self.artifact_loader(episode_id, "transcript_review")
        ai_knowledge = self.latest_ai_output(episode_id, "knowledge")
        if ai_knowledge:
            ai_knowledge = {
                **ai_knowledge,
                "display_output": project_knowledge_chapters(ai_knowledge["output"]),
            }
        ai_review = self.latest_ai_output(episode_id, "review")
        ai_cleanup = self.latest_ai_output(episode_id, "transcript.cleanup")
        speaker_diarization = self.load_speaker_diarization(
            episode_id,
            str(audio_item.get("sha256") or "") if audio_item else None,
        )
        segment_payload = [dict(row) for row in segments]
        timed_sentences = self._transcript_sentences(
            episode_id,
            sections,
            segment_payload,
            list(insights.get("outline") or []),
            speaker_diarization,
            review_item=review_item,
        )
        raw_description = str(episode["description"] or "")
        shownotes_description = (
            str(shownotes_source["shownotes_html"])
            if shownotes_source is not None
            else raw_description
        )
        media_source_url = str(
            (import_metadata["source_url"] if import_metadata is not None else None)
            or episode["episode_url"]
            or episode["enclosure_url"]
            or ""
        )
        imported_source_type = (
            str(import_metadata["source_type"]) if import_metadata is not None else None
        )
        video_id = (
            self.youtube_video_id(media_source_url)
            if imported_source_type == "youtube" or episode["enclosure_type"] == "video/youtube"
            else None
        )
        description_text = raw_description if video_id else self.plain_text(raw_description)
        description_html = self.sanitize_show_notes(shownotes_description)
        resolved_title = title or episode["title"]
        media_payload = {
            "kind": "youtube" if video_id else "audio",
            "source_url": media_source_url or None,
            "youtube_video_id": video_id,
        }
        speaker_diarization_meta = (
            {key: value for key, value in speaker_diarization.items() if key != "turns"}
            if speaker_diarization
            else None
        )
        artifacts_payload = [
            {
                "kind": row["kind"],
                "status": row["status"],
                "sha256": row["sha256"],
                "size_bytes": row["size_bytes"],
                "model_or_tool_version": row["model_or_tool_version"],
            }
            for row in artifacts_rows
        ]
        quality_payload = {
            "corrected_sha256": file_sha256,
            "review_gate": "PASS"
            if review_item is not None
            else ("UNREVIEWED" if corrected_file is not None else "PENDING"),
            "has_audio": local_audio_available,
            "can_stream": local_audio_available or remote_audio_available,
            "audio_source": "local"
            if local_audio_available
            else ("remote" if remote_audio_available else "missing"),
            "has_corrected": corrected_file is not None,
            "workspace_ready": corrected_file is not None and ai_knowledge is not None,
            "human_gold": False,
            "paid_api_used": False,
            "ai_provider_used": bool(ai_knowledge or ai_review or ai_cleanup),
        }

        if db_token is not None and self.data_root is not None:
            canonical_row = artifacts_by_kind.get("transcript_canonical")
            canonical_path = (
                Path(str(canonical_row["path"]))
                if canonical_row is not None and canonical_row["path"]
                else None
            )
            ai_corr_row = artifacts_by_kind.get("transcript_corrected_ai")
            ai_corr_path = (
                Path(str(ai_corr_row["path"]))
                if ai_corr_row is not None and ai_corr_row["path"]
                else None
            )
            diarization_probe = self.data_root / "diarization" / f"{episode_id}.speaker-turns.json"
            self._projection_cache.put(
                episode_id,
                CachedEpisodeContent(
                    last_db_token=db_token,
                    cached_at=time.monotonic(),
                    episode_core=ep_core,
                    db_content_signature=db_sig,
                    corrected_sha256=corrected_digest,
                    canonical_path=canonical_path,
                    canonical_stat=file_stat_token(canonical_path),
                    audio_path=audio_file_path,
                    audio_stat=file_stat_token(audio_file_path),
                    ai_corrected_path=ai_corr_path,
                    ai_corrected_stat=file_stat_token(ai_corr_path),
                    diarization_probe_path=diarization_probe,
                    diarization_stat=file_stat_token(diarization_probe),
                    title=resolved_title,
                    description_text=description_text,
                    description_html=description_html,
                    media=dict(media_payload),
                    transcript_markdown=markdown,
                    sections=[
                        {"title": s["title"], "paragraphs": list(s.get("paragraphs") or ())}
                        for s in sections
                    ],
                    segments=[dict(seg) for seg in segment_payload],
                    sentences=[dict(sent) for sent in timed_sentences],
                    speaker_diarization=speaker_diarization_meta,
                    insights=insights,
                    artifacts=artifacts_payload,
                    ai_knowledge=ai_knowledge,
                    ai_review=ai_review,
                    ai_cleanup=ai_cleanup,
                    quality=dict(quality_payload),
                ),
            )

        return {
            "episode": {
                **dict(episode),
                "description": description_text,
                "description_html": description_html,
            },
            "title": resolved_title,
            "media": media_payload,
            "transcript_markdown": markdown,
            "sections": sections,
            "segments": segment_payload,
            "sentences": timed_sentences,
            "speaker_diarization": speaker_diarization_meta,
            "insights": insights,
            "artifacts": artifacts_payload,
            "state": state_payload,
            "highlights": highlights_payload,
            "clips": clips_payload,
            "ai": {
                "knowledge": ai_knowledge,
                "review": ai_review,
                "cleanup": ai_cleanup,
                "settings": ai_settings_payload,
            },
            "navigation": navigation_payload,
            "related": related_episodes,
            "quality": quality_payload,
        }


def _empty_like(value: Any) -> Any:
    return type(value)() if isinstance(value, list | dict | str) else None


def _without_processed_content(payload: dict[str, Any]) -> dict[str, Any]:
    """What a user who has not unlocked a processed episode sees: the episode, its shownotes
    and their own state, shaped exactly like an episode nobody has processed yet."""
    locked = dict(payload)
    processed_keys = (
        "transcript_markdown",
        "sections",
        "segments",
        "sentences",
        "speaker_diarization",
        "artifacts",
    )
    for key in processed_keys:
        if key in locked:
            locked[key] = _empty_like(locked[key])
    insights = locked.get("insights")
    if isinstance(insights, dict):
        locked["insights"] = {key: _empty_like(value) for key, value in insights.items()}
    locked["ai"] = {**locked["ai"], "knowledge": None, "review": None, "cleanup": None}
    locked["quality"] = {
        **locked["quality"],
        "corrected_sha256": "",
        "review_gate": "PENDING",
        "has_corrected": False,
        "workspace_ready": False,
        "ai_provider_used": False,
    }
    return locked
