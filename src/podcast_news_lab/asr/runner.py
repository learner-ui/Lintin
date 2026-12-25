from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import tempfile
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from sqlite3 import Row

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.asr.cleanup import clean_segments
from podcast_news_lab.asr.contracts import (
    ASRProviderPort,
    ASRProviderResponsePort,
    ASRTranscriptionRequest,
    JSONScalar,
    build_asr_job_identity,
)
from podcast_news_lab.asr.faithful import render_faithful_markdown
from podcast_news_lab.asr.local_backend import MLXWhisperBackend
from podcast_news_lab.asr.normalizer import transcript_result_from_canonical
from podcast_news_lab.asr.openai_backend import OpenAITranscriptionBackend
from podcast_news_lab.asr.prompting import build_initial_prompt
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import probe_audio, sha256_file
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment
from podcast_news_lab.search.indexing import CORRECTED_INDEX_VERSION, build_corrected_chunks
from podcast_news_lab.transcript_publication import (
    PublishedArtifact,
    PublishedTranscriptChunk,
    TranscriptPublicationStore,
)
from podcast_news_lab.transcript_text import (
    build_timed_transcript_sentences,
    parse_markdown_sections,
)

ASREngine = ASRBackend | ASRProviderPort


def backend_available(name: str) -> tuple[bool, str]:
    if name == "openai":
        return (bool(os.getenv("OPENAI_API_KEY")), "OPENAI_API_KEY")
    if name == "mlx-whisper":
        try:
            completed = subprocess.run(
                [sys.executable, "-c", "import mlx_whisper; print('runtime available')"],
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return False, "runtime probe timed out"
        if completed.returncode == 0:
            return True, completed.stdout.strip() or "runtime available"
        detail = (completed.stderr or completed.stdout).strip().splitlines()
        return False, detail[-1] if detail else "runtime probe failed"
    return False, "unknown backend"


def create_backend(config: AppConfig, requested: str = "auto") -> ASRBackend:
    selected = requested if requested != "auto" else config.asr.backend
    if selected == "auto":
        local_available, _ = backend_available("mlx-whisper")
        selected = "mlx-whisper" if local_available else "openai"
    if selected in {"mlx", "local", "mlx-whisper"}:
        return MLXWhisperBackend(config.asr.local_model)
    if selected == "openai":
        return OpenAITranscriptionBackend(config.asr.cloud_model)
    raise ValueError(f"Unsupported ASR backend: {selected}")


def _srt_timestamp(seconds: float) -> str:
    milliseconds = max(0, round(seconds * 1000))
    hours, milliseconds = divmod(milliseconds, 3_600_000)
    minutes, milliseconds = divmod(milliseconds, 60_000)
    secs, milliseconds = divmod(milliseconds, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{milliseconds:03d}"


def _write_srt(path: Path, segments: list[TranscriptSegment]) -> None:
    blocks = []
    for index, segment in enumerate(segments, start=1):
        blocks.append(
            f"{index}\n{_srt_timestamp(segment.start_seconds)} --> "
            f"{_srt_timestamp(segment.end_seconds)}\n{segment.text}\n"
        )
    path.write_text("\n".join(blocks), encoding="utf-8")


def _engine_identity(engine: ASREngine) -> tuple[str, str, Mapping[str, JSONScalar]]:
    if isinstance(engine, ASRProviderPort):
        raw_options = getattr(engine, "identity_options", {})
        if not isinstance(raw_options, Mapping):
            raise TypeError("ASR provider identity_options must be a mapping")
        return engine.provider, engine.model, dict(raw_options)
    return engine.name, engine.model, {}


def transcribe_row(
    row: Row,
    database: Database,
    config: AppConfig,
    backend: ASREngine,
    output_dir: Path | None = None,
    artifact_prefix: str = "transcript",
    persist_segments: bool = True,
    artifact_version: str | None = None,
    record_failure_artifacts: bool = True,
) -> TranscriptResult:
    episode_id = int(row["id"])
    audio_path = Path(row["audio_path"])
    probe = probe_audio(audio_path)
    audio_sha = row["audio_sha256"] or sha256_file(audio_path)
    directory = output_dir or config.storage.root / "transcripts"
    directory.mkdir(parents=True, exist_ok=True)
    if artifact_version is not None and (
        not artifact_version
        or any(
            character not in "0123456789abcdefghijklmnopqrstuvwxyz-"
            for character in artifact_version
        )
    ):
        raise ValueError("artifact_version must contain lowercase letters, digits, or hyphens")
    base_stem = (
        str(episode_id) if artifact_prefix == "transcript" else f"{episode_id}.{artifact_prefix}"
    )
    stem = f"{base_stem}.{artifact_version}" if artifact_version else base_stem
    final_paths = {
        "raw": directory / f"{stem}.raw.json",
        "clean": directory / f"{stem}.clean.md",
        "corrected": directory / f"{stem}.corrected.md",
        "srt": directory / f"{stem}.srt",
        "canonical": directory / f"{stem}.canonical.json",
        "provider_raw": directory / f"{stem}.provider-response.json",
    }
    kind_raw = f"{artifact_prefix}_raw"
    kind_canonical = f"{artifact_prefix}_canonical"
    kind_provider_raw = f"{artifact_prefix}_provider_raw"
    uses_provider_port = isinstance(backend, ASRProviderPort)
    captures_provider_response = isinstance(backend, ASRProviderResponsePort)
    engine_name, engine_model, identity_options = _engine_identity(backend)
    row_values = dict(row)
    initial_prompt = build_initial_prompt(row_values)
    request = ASRTranscriptionRequest(
        audio_path=audio_path,
        audio_sha256=audio_sha,
        audio_duration_seconds=probe.duration_seconds,
        source_url=row_values.get("asr_source_url"),
        language=config.asr.language,
        initial_prompt=initial_prompt,
    )
    job_identity = build_asr_job_identity(
        request,
        provider=engine_name,
        model=engine_model,
        provider_options=identity_options,
    )
    model_or_tool_version = f"{engine_name}:{engine_model}"
    failure_artifacts = [(kind_raw, final_paths["raw"])]
    if uses_provider_port:
        failure_artifacts.append((kind_canonical, final_paths["canonical"]))
    if captures_provider_response:
        failure_artifacts.append((kind_provider_raw, final_paths["provider_raw"]))
    if record_failure_artifacts:
        for kind, path in failure_artifacts:
            database.upsert_artifact(
                episode_id,
                kind,
                path,
                "in_progress",
                model_or_tool_version=model_or_tool_version,
            )
    started = datetime.now(UTC)
    moved_paths: list[Path] = []
    backups: list[tuple[Path, Path]] = []
    try:
        staging_root = directory / ".staging"
        staging_root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(
            prefix=f"episode-{episode_id}-",
            dir=staging_root,
        ) as temporary:
            stage = Path(temporary)
            stage_paths = {name: stage / path.name for name, path in final_paths.items()}
            canonical = None
            provider_response = None
            if captures_provider_response:
                provider_response = backend.transcribe_with_response(request)
                canonical = provider_response.transcript
                result = transcript_result_from_canonical(canonical)
            elif uses_provider_port:
                canonical = backend.transcribe(request)
                result = transcript_result_from_canonical(canonical)
            else:
                result = backend.transcribe(audio_path, config.asr.language, initial_prompt)
            cleaned = clean_segments(result.segments)
            if not cleaned:
                raise RuntimeError("ASR returned no non-empty transcript segments")
            if cleaned[-1].end_seconds > probe.duration_seconds + 10:
                raise RuntimeError("ASR timestamps exceed audio duration")
            cleaned_result = result.model_copy(
                update={"segments": cleaned, "text": "".join(segment.text for segment in cleaned)}
            )
            completed = datetime.now(UTC)
            payload = {
                "episode_guid": row["guid"],
                "episode_id": episode_id,
                "audio_sha256": audio_sha,
                "audio_duration_seconds": probe.duration_seconds,
                "job_identity": job_identity.model_dump(),
                "asr": {
                    "backend": result.backend,
                    "model": result.model,
                    "version": result.model_version,
                    "parameters": {
                        "language": config.asr.language,
                        "metadata_prompt": True,
                        "metadata_prompt_chars": len(initial_prompt),
                        "fidelity_mode": "verbatim",
                        "provider_options": dict(identity_options),
                    },
                },
                "transcription_started_at": started.isoformat(),
                "transcription_completed_at": completed.isoformat(),
                "timestamp_origin": result.timestamp_origin,
                "timestamp_granularity": (
                    "model segment" if result.timestamp_origin == "model_segment" else "audio chunk"
                ),
                "detected_language": result.language,
                "text": result.text,
                "segments": [segment.model_dump() for segment in result.segments],
                "cleaning": {
                    "derived_segment_count": len(cleaned),
                    "removed_segment_count": len(result.segments) - len(cleaned),
                    "rules": [
                        "collapse obvious repeated phrase runs",
                        "drop consecutive duplicate short segments",
                        "normalize horizontal whitespace",
                    ],
                },
                "chunk_mapping": [],
                "errors": [],
                "retries": result.retries,
            }
            if provider_response is not None:
                stage_paths["provider_raw"].write_bytes(provider_response.raw_body)
                payload["provider_response_artifact"] = {
                    "kind": kind_provider_raw,
                    "media_type": provider_response.media_type,
                    "sha256": sha256_file(stage_paths["provider_raw"]),
                }
            if canonical is not None:
                stage_paths["canonical"].write_text(
                    json.dumps(
                        {
                            "job_identity": job_identity.model_dump(),
                            "transcript": canonical.model_dump(mode="json"),
                        },
                        ensure_ascii=False,
                        indent=2,
                    ),
                    encoding="utf-8",
                )
            stage_paths["raw"].write_text(
                json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            stage_paths["clean"].write_text(
                f"# {row['title']}\n\n" + "\n\n".join(segment.text for segment in cleaned) + "\n",
                encoding="utf-8",
            )
            corrected_markdown = render_faithful_markdown(str(row["title"]), cleaned)
            stage_paths["corrected"].write_text(corrected_markdown, encoding="utf-8")
            _write_srt(stage_paths["srt"], cleaned)

            succeeded_artifacts = [
                (kind_raw, "raw"),
                (f"{artifact_prefix}_clean", "clean"),
                (f"{artifact_prefix}_corrected", "corrected"),
                (f"{artifact_prefix}_srt", "srt"),
            ]
            if canonical is not None:
                succeeded_artifacts.append((kind_canonical, "canonical"))
            if provider_response is not None:
                succeeded_artifacts.append((kind_provider_raw, "provider_raw"))

            corrected_chunks: list[PublishedTranscriptChunk] = []
            if persist_segments and artifact_prefix == "transcript":
                _, sections = parse_markdown_sections(corrected_markdown)
                timed_sentences = build_timed_transcript_sentences(
                    sections,
                    [segment.model_dump() for segment in cleaned],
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
                    raise RuntimeError("corrected transcript indexing produced no evidence chunks")

            try:
                for _, name in succeeded_artifacts:
                    final_path = final_paths[name]
                    if final_path.exists():
                        if artifact_version:
                            raise RuntimeError("immutable transcript artifact already exists")
                        backup = stage / f"backup-{name}{final_path.suffix}"
                        os.replace(final_path, backup)
                        backups.append((backup, final_path))
                    os.replace(stage_paths[name], final_path)
                    moved_paths.append(final_path)

                publications = [
                    PublishedArtifact(
                        kind=kind,
                        path=final_paths[name],
                        sha256=sha256_file(final_paths[name]),
                        size_bytes=final_paths[name].stat().st_size,
                        model_or_tool_version=f"{result.backend}:{result.model}",
                    )
                    for kind, name in succeeded_artifacts
                ]
                if persist_segments and artifact_prefix == "transcript":
                    TranscriptPublicationStore(database).publish_transcription(
                        episode_id,
                        artifacts=publications,
                        segments=cleaned,
                        corrected_chunks=corrected_chunks,
                    )
                else:
                    for publication in publications:
                        database.upsert_artifact(
                            episode_id,
                            publication.kind,
                            publication.path,
                            "succeeded",
                            sha256=publication.sha256,
                            size_bytes=publication.size_bytes,
                            model_or_tool_version=publication.model_or_tool_version,
                        )
            except Exception:
                for path in moved_paths:
                    path.unlink(missing_ok=True)
                for backup, original in reversed(backups):
                    if backup.exists():
                        os.replace(backup, original)
                moved_paths.clear()
                backups.clear()
                raise
    except Exception as exc:
        for path in moved_paths:
            path.unlink(missing_ok=True)
        for backup, original in reversed(backups):
            if backup.exists():
                os.replace(backup, original)
        if record_failure_artifacts:
            for kind, path in failure_artifacts:
                database.upsert_artifact(
                    episode_id,
                    kind,
                    path,
                    "failed",
                    model_or_tool_version=model_or_tool_version,
                    error_message=str(exc),
                )
        raise
    return cleaned_result


def transcribe_pending(
    database: Database,
    config: AppConfig,
    logger: logging.Logger,
    backend_name: str = "auto",
    failed_only: bool = False,
    episode_ids: list[int] | None = None,
    force: bool = False,
) -> tuple[int, list[str]]:
    rows = database.pending_transcription_rows(
        failed_only=failed_only,
        episode_ids=episode_ids,
        force=force,
    )
    if not rows:
        return 0, []
    backend = create_backend(config, backend_name)
    failures: list[str] = []
    started = time.monotonic()
    for index, row in enumerate(rows, start=1):
        try:
            transcribe_row(row, database, config, backend)
        except Exception as exc:  # noqa: BLE001 - per-episode isolation
            failures.append(f"{row['id']} {row['title']}: {exc}")
            logger.error("转录失败 [%s] %s: %s", row["id"], row["title"], exc)
        elapsed = max(time.monotonic() - started, 0.001)
        rate = index / elapsed
        eta = (len(rows) - index) / rate if rate else 0
        logger.info(
            "转录进度 %d/%d，成功 %d，失败 %d，预计剩余 %.1f 分钟",
            index,
            len(rows),
            index - len(failures),
            len(failures),
            eta / 60,
        )
    return len(rows) - len(failures), failures
