from __future__ import annotations

import hashlib
import logging
import threading
import time
from collections.abc import Callable, Mapping
from contextlib import nullcontext
from pathlib import Path
from typing import Any, Protocol, TypeAlias, cast
from urllib.parse import urlsplit

from podcast_news_lab.asr.assemblyai import AssemblyAIASRAdapter
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRJobIdentity,
    ASRProviderError,
    ASRProviderPort,
    ASRProviderResponse,
    ASRProviderResponsePort,
    ASRRequestOutcome,
    ASRTranscriptionRequest,
    CanonicalTranscript,
    JSONScalar,
    build_asr_job_identity,
)
from podcast_news_lab.asr.deepinfra import DeepInfraASRAdapter
from podcast_news_lab.asr.elevenlabs import ElevenLabsASRAdapter
from podcast_news_lab.asr.local_adapter import LocalASRAdapter
from podcast_news_lab.asr.local_backend import MLXWhisperBackend
from podcast_news_lab.asr.prompting import build_initial_prompt
from podcast_news_lab.asr.provider_lifecycle import close_asr_adapter
from podcast_news_lab.asr.provider_store import (
    ASRCredentialUnavailable,
    ASRProviderStore,
    SelectedASRCredential,
)
from podcast_news_lab.asr.run_store import ASRRunStore, validate_confirmation_id
from podcast_news_lab.asr.runner import transcribe_row
from podcast_news_lab.asr.tingwu import TingwuASRAdapter
from podcast_news_lab.asr.transcript_cache import find_cached_transcript_delegate
from podcast_news_lab.asr.transport_audio import (
    FULL_AUDIO_UPLOAD_PROFILE,
    FullAudioUploadPreparationError,
    prepare_full_audio_upload,
)
from podcast_news_lab.config import AppConfig
from podcast_news_lab.db import Database
from podcast_news_lab.download.integrity import sha256_file, validate_existing
from podcast_news_lab.download.manager import DownloadManager, InsufficientDiskSpaceError


class ASREpisodeProcessingError(ValueError):
    pass


class ASREpisodeConfirmationRequired(ASREpisodeProcessingError):
    pass


class EpisodeAdapterFactory(Protocol):
    def __call__(
        self,
        profile: dict[str, Any],
        credential: SelectedASRCredential | None,
        config: AppConfig,
    ) -> ASRProviderPort: ...


EpisodeSubmitter: TypeAlias = Callable[[Callable[[], None]], Any]
EpisodePostProcessor: TypeAlias = Callable[[], None]


def default_episode_adapter(
    profile: dict[str, Any],
    credential: SelectedASRCredential | None,
    config: AppConfig,
) -> ASRProviderPort:
    provider_type = str(profile["provider_type"])
    if provider_type == "elevenlabs":
        if credential is None:
            raise ASREpisodeProcessingError("ElevenLabs requires a ready credential")
        return ElevenLabsASRAdapter(
            credential.api_key, model=credential.model, base_url=credential.base_url
        )
    if provider_type == "deepinfra":
        if credential is None:
            raise ASREpisodeProcessingError("DeepInfra requires a ready credential")
        return DeepInfraASRAdapter(
            credential.api_key, model=credential.model, base_url=credential.base_url
        )
    if provider_type == "assemblyai":
        if credential is None:
            raise ASREpisodeProcessingError("AssemblyAI requires a ready credential")
        return AssemblyAIASRAdapter(
            credential.api_key,
            model=credential.model,
            base_url=credential.base_url,
            checkpoint_dir=config.storage.root / "asr-checkpoints" / f"profile-{profile['id']}",
            poll_timeout_seconds=3600,
        )
    if provider_type == "tingwu":
        if credential is None:
            raise ASREpisodeProcessingError("Tingwu requires a ready credential bundle")
        return TingwuASRAdapter(
            credential.access_key_id, credential.access_key_secret,
            credential.app_key, credential.oss_bucket, model=credential.model,
        )
    if provider_type == "local":
        model = str(profile.get("selected_model") or config.asr.local_model)
        return LocalASRAdapter(MLXWhisperBackend(model))
    raise ASREpisodeProcessingError("This ASR provider adapter is not implemented yet")


class _ObservedAdapter:
    def __init__(
        self,
        delegate: ASRProviderPort,
        *,
        identity_options: Mapping[str, JSONScalar],
    ) -> None:
        self.delegate = delegate
        self.provider = delegate.provider
        self.model = delegate.model
        self.capabilities = delegate.capabilities
        self.identity_options = dict(identity_options)
        self.called = False
        self.transcript: CanonicalTranscript | None = None
        self._closed = False

    def close(self) -> None:
        """Release the delegate's optional provider resources exactly once."""

        if self._closed:
            return
        close_asr_adapter(self.delegate)
        self._closed = True

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        self.called = True
        self.transcript = self.delegate.transcribe(request)
        return self.transcript


class _ObservedResponseAdapter(_ObservedAdapter):
    def __init__(
        self,
        delegate: ASRProviderPort,
        *,
        identity_options: Mapping[str, JSONScalar],
    ) -> None:
        super().__init__(delegate, identity_options=identity_options)
        self.response: ASRProviderResponse | None = None

    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse:
        self.called = True
        response_port = cast(ASRProviderResponsePort, self.delegate)
        self.response = response_port.transcribe_with_response(request)
        self.transcript = self.response.transcript
        return self.response


def _request_id_evidence(request_id: str | None) -> tuple[str | None, str | None]:
    if not request_id:
        return None, None
    digest = hashlib.sha256(request_id.encode("utf-8")).hexdigest()
    return digest, f"…{request_id[-6:]}"


def _speaker_count(transcript: CanonicalTranscript | None) -> int:
    if transcript is None:
        return 0
    return len(
        {
            speaker
            for speaker in [
                *(word.speaker for word in transcript.words),
                *(segment.speaker for segment in transcript.segments),
            ]
            if speaker
        }
    )


class ASREpisodeProcessingService:
    """Start one explicitly confirmed episode transcription without automatic ASR retry."""

    def __init__(
        self,
        database: Database,
        provider_store: ASRProviderStore,
        run_store: ASRRunStore,
        config: AppConfig,
        *,
        submit: EpisodeSubmitter,
        adapter_factory: EpisodeAdapterFactory = default_episode_adapter,
        logger: logging.Logger | None = None,
        on_finished: Callable[[int], object] | None = None,
        max_user_running_jobs: int = 1,
        max_user_active_jobs: int = 3,
    ) -> None:
        self.database = database
        # Hosted mode releases the downloaded audio after every run (ADR 0001).
        self.on_finished = on_finished
        self.provider_store = provider_store
        self.run_store = run_store
        self.config = config
        self.submit = submit
        self.adapter_factory = adapter_factory
        self.logger = logger or logging.getLogger("podcast_news_lab.asr.episode_processing")
        self.max_user_running_jobs = max(1, int(max_user_running_jobs))
        self.max_user_active_jobs = max(self.max_user_running_jobs, int(max_user_active_jobs))
        self._start_lock = threading.Lock()

    def start(
        self,
        episode_id: int,
        *,
        profile_id: int,
        confirmation_id: str,
        confirm_asr: bool,
        mode: str,
        post_processor: EpisodePostProcessor | None = None,
    ) -> dict[str, Any]:
        if not confirm_asr:
            raise ASREpisodeConfirmationRequired(
                "Episode ASR requires explicit confirmation of audio processing"
            )
        validate_confirmation_id(confirmation_id)
        with self._start_lock:
            existing = self.run_store.get_by_confirmation(confirmation_id)
            if existing is not None:
                if (
                    existing.get("purpose") != "EPISODE_TRANSCRIPTION"
                    or existing.get("episode_id") != episode_id
                    or existing.get("provider_profile_id") != profile_id
                ):
                    raise ASREpisodeProcessingError(
                        "confirmation_id is already bound to another ASR request"
                    )
                return self._public_start(existing, deduplicated=True)

            active = self.run_store.get_active_episode_run(episode_id)
            if active is not None:
                return self._public_start(active, deduplicated=True, active_reused=True)

            user_counts = self.run_store.count_user_active_episode_runs()
            if user_counts["active"] >= self.max_user_active_jobs:
                max_queued = self.max_user_active_jobs - self.max_user_running_jobs
                raise ASREpisodeProcessingError(
                    f"当前最多可同时发起 {self.max_user_active_jobs} 个单集处理任务"
                    f"（{self.max_user_running_jobs} 个处理中 + {max_queued} 个排队中），"
                    "请等待当前任务完成后再试。"
                )

            rows = self.database.episode_rows([episode_id])
            if not rows:
                raise ASREpisodeProcessingError("Episode not found")
            row = rows[0]
            profile = self.provider_store.get_profile(profile_id)
            if not profile["enabled"]:
                raise ASREpisodeProcessingError("ASR provider profile is disabled")
            if profile["adapter_status"] != "available":
                raise ASREpisodeProcessingError("ASR provider adapter is unavailable")

            audio_path, audio_sha256, audio_duration_seconds, audio_ready = (
                self._initial_audio_metadata(row)
            )
            execution_row = dict(row)
            execution_row["audio_path"] = str(audio_path)
            execution_row["audio_sha256"] = audio_sha256
            execution_row["asr_audio_ready"] = audio_ready
            execution_row["asr_queued_behind_active"] = (
                user_counts["running"] >= self.max_user_running_jobs
            )
            is_youtube = self._is_youtube_episode(execution_row)
            source_url = None if is_youtube else self._public_source_url(execution_row)
            execution_row["asr_source_url"] = source_url
            execution_row["asr_language"] = None if is_youtube else self.config.asr.language
            credential: SelectedASRCredential | None = None
            if profile["provider_type"] != "local":
                try:
                    credential = self.provider_store.select_credential(
                        profile_id,
                        required_capabilities=frozenset({"transcription"}),
                    )
                except ASRCredentialUnavailable as exc:
                    raise ASREpisodeProcessingError(str(exc)) from exc

            delegate = self.adapter_factory(profile, credential, self.config)
            submitted = self._submit_episode_adapter(
                delegate,
                profile=profile,
                credential=credential,
                episode_id=episode_id,
                profile_id=profile_id,
                confirmation_id=confirmation_id,
                mode=mode,
                audio_path=audio_path,
                audio_sha256=audio_sha256,
                audio_duration_seconds=audio_duration_seconds,
                source_url=source_url,
                is_youtube=is_youtube,
                source_row=dict(row),
                execution_row=execution_row,
                post_processor=post_processor,
            )
            if isinstance(submitted, dict):
                return submitted
            run_id, submission, started_event, queued_behind = submitted
        cancelled_fn = getattr(submission, "cancelled", None)
        if not queued_behind and not (callable(cancelled_fn) and bool(cancelled_fn())):
            started_event.wait(timeout=0.05)
        current_run = self.run_store.get_run(run_id)
        init_stage = "transcribing" if audio_ready else "preparing_audio"
        return self._public_start(
            current_run,
            deduplicated=False,
            queued_behind_active=queued_behind,
            initial_stage=init_stage if current_run["status"] == "RUNNING" else "queued",
        )

    def _submit_episode_adapter(
        self,
        delegate: ASRProviderPort,
        *,
        profile: Mapping[str, Any],
        credential: SelectedASRCredential | None,
        episode_id: int,
        profile_id: int,
        confirmation_id: str,
        mode: str,
        audio_path: Path,
        audio_sha256: str,
        audio_duration_seconds: float,
        source_url: str | None,
        is_youtube: bool,
        source_row: Mapping[str, Any],
        execution_row: dict[str, Any],
        post_processor: EpisodePostProcessor | None,
    ) -> dict[str, Any] | tuple[str, Any, threading.Event, bool]:
        """Build and submit one adapter, transferring cleanup to its worker."""

        observed: _ObservedAdapter | None = None
        ownership_transferred = False
        try:
            delegate_options = getattr(delegate, "identity_options", {})
            supports_source_url = bool(delegate_options.get("supports_source_url"))
            uses_file_upload = bool(delegate_options.get("file_upload")) and not (
                source_url is not None and supports_source_url
            )
            # A missing public URL means the provider must receive the local
            # file.  Local ASR has no credential and does not need a transport
            # staging representation.
            if source_url is None and credential is not None:
                uses_file_upload = True
            prepare_full_upload = uses_file_upload
            execution_row["asr_prepare_full_upload"] = prepare_full_upload
            identity_options: dict[str, JSONScalar] = dict(delegate_options)
            identity_options.update(
                {
                    "profile_id": profile_id,
                    "profile_base_url": str(profile.get("base_url") or ""),
                    "processing_mode": mode,
                    "input_method": "file_upload" if uses_file_upload else "source_url",
                }
            )
            if prepare_full_upload:
                identity_options["upload_media_profile"] = FULL_AUDIO_UPLOAD_PROFILE
            if isinstance(delegate, ASRProviderResponsePort):
                observed = _ObservedResponseAdapter(
                    delegate,
                    identity_options=identity_options,
                )
            else:
                observed = _ObservedAdapter(delegate, identity_options=identity_options)
            assert observed is not None

            request = ASRTranscriptionRequest(
                audio_path=audio_path,
                audio_sha256=audio_sha256,
                audio_duration_seconds=audio_duration_seconds,
                source_url=source_url,
                language=None if is_youtube else self.config.asr.language,
                initial_prompt=build_initial_prompt(source_row),
            )
            identity = build_asr_job_identity(
                request,
                provider=observed.provider,
                model=observed.model,
                provider_options=observed.identity_options,
            )
            run, created = self.run_store.create_attempt(
                identity=identity,
                confirmation_id=confirmation_id,
                profile_id=profile_id,
                credential_id=credential.credential_id if credential else None,
                requested_language=request.language,
                audio_duration_seconds=request.audio_duration_seconds,
                purpose="EPISODE_TRANSCRIPTION",
                episode_id=episode_id,
                initial_stage=(
                    "TRANSCRIBE" if execution_row.get("asr_audio_ready") else "PREPARING_AUDIO"
                ),
            )
            if not created:
                return self._public_start(run, deduplicated=True)
            if mode in {"draft", "faithful"}:
                self.run_store.record_user_episode_request(
                    run_id=str(run["id"]),
                    episode_id=episode_id,
                    mode=mode,
                    include_ai=post_processor is not None,
                )
            inline_space_error: list[InsufficientDiskSpaceError] = []
            started_event = threading.Event()
            queued_behind = bool(execution_row.get("asr_queued_behind_active"))
            execution_row["asr_caller_thread"] = threading.get_ident()
            execution_row["asr_inline_space_error"] = inline_space_error
            execution_row["asr_started_event"] = started_event
            try:
                submission = self.submit(
                    lambda: self._run(run, execution_row, observed, credential, post_processor)
                )
            except Exception as exc:
                self.run_store.mark_running(str(run["id"]))
                self.run_store.complete_failure(
                    str(run["id"]),
                    request_outcome=ASRRequestOutcome.NOT_SUBMITTED.value,
                    error_category=ASRErrorCategory.UNKNOWN.value,
                    safe_to_failover=False,
                    latency_ms=0,
                    error_message="ASR worker could not be scheduled",
                    network_request_performed=False,
                    audio_uploaded=False,
                )
                raise ASREpisodeProcessingError("ASR worker could not be scheduled") from exc
            if inline_space_error:
                raise inline_space_error[0]
            self._attach_adapter_cleanup(submission, observed)
            ownership_transferred = True
            return str(run["id"]), submission, started_event, queued_behind
        finally:
            if not ownership_transferred:
                close_asr_adapter(observed if observed is not None else delegate)

    @staticmethod
    def _attach_adapter_cleanup(submission: Any, adapter: _ObservedAdapter) -> None:
        """Close a queued adapter if its Future is cancelled before worker start."""

        add_done_callback = getattr(submission, "add_done_callback", None)
        if callable(add_done_callback):
            add_done_callback(lambda _future: adapter.close())

    @staticmethod
    def _is_youtube_episode(row: Mapping[str, Any]) -> bool:
        if str(row.get("enclosure_type") or "").strip().lower() == "video/youtube":
            return True
        for field in ("enclosure_url", "episode_url"):
            candidate = str(row.get(field) or "").strip()
            if not candidate:
                continue
            hostname = (urlsplit(candidate).hostname or "").lower().rstrip(".")
            if (
                hostname == "youtu.be"
                or hostname == "youtube.com"
                or hostname.endswith(".youtube.com")
            ):
                return True
        return False

    @staticmethod
    def _public_source_url(row: Mapping[str, Any]) -> str | None:
        for field in ("enclosure_url", "episode_url"):
            candidate = str(row.get(field) or "").strip()
            if not candidate.startswith("https://"):
                continue
            try:
                return ASRTranscriptionRequest(
                    audio_path=Path("source-url-validation"),
                    audio_sha256="0" * 64,
                    audio_duration_seconds=1,
                    source_url=candidate,
                ).source_url
            except ValueError:
                continue
        return None

    @staticmethod
    def _valid_sha256(value: Any) -> str | None:
        text = str(value or "").strip().lower()
        return text if len(text) == 64 and all(c in "0123456789abcdef" for c in text) else None

    def _initial_audio_metadata(self, row: Any) -> tuple[Path, str, float, bool]:
        episode_id = int(row["id"])
        artifact = self.database.artifact(episode_id, "audio")
        if artifact is not None and artifact["status"] == "succeeded" and artifact["path"]:
            path = Path(str(artifact["path"]))
            if path.is_file():
                stored_sha = self._valid_sha256(artifact["sha256"])
                row_dur = float(row["duration_seconds"] or 0.0)
                if stored_sha and row_dur > 0:
                    return path, stored_sha, row_dur, False
                probe = validate_existing(path, stored_sha)
                return path, stored_sha or sha256_file(path), probe.duration_seconds, True
        DownloadManager(
            self.database, self.config.storage.root, self.config.download, self.logger
        ).preflight_episode_space(row)
        provisional_sha = (
            self._valid_sha256(artifact["sha256"] if artifact else None)
            or hashlib.sha256(
                f"pending-audio:{episode_id}:{row['enclosure_url']}:{row['rss_item_hash']}".encode()
            ).hexdigest()
        )
        duration = max(1.0, float(row["duration_seconds"] or 60.0))
        pending_path = self.config.storage.root / "audio" / f"pending-{episode_id}.audio"
        return pending_path, provisional_sha, duration, False

    def _prepare_audio(self, row: Any) -> tuple[Path, str, float]:
        episode_id = int(row["id"])
        artifact = self.database.artifact(episode_id, "audio")
        if artifact is not None and artifact["status"] == "succeeded" and artifact["path"]:
            path = Path(str(artifact["path"]))
            if path.is_file():
                stored_sha = self._valid_sha256(artifact["sha256"])
                probe = validate_existing(path, stored_sha)
                return path, stored_sha or sha256_file(path), probe.duration_seconds
        result = DownloadManager(
            self.database, self.config.storage.root, self.config.download, self.logger
        ).download_one(row)
        return result.path, result.sha256, result.duration_seconds

    def _reusable_adapter(
        self, adapter: _ObservedAdapter, identity: ASRJobIdentity, *, run_id: str
    ) -> _ObservedAdapter:
        delegate = find_cached_transcript_delegate(
            self.run_store,
            self.config.storage.root / "transcripts",
            identity=identity,
            run_id=run_id,
            provider=adapter.provider,
            model=adapter.model,
            capabilities=adapter.capabilities,
            identity_options=adapter.identity_options,
        )
        if delegate is None:
            return adapter
        if isinstance(delegate, ASRProviderResponsePort):
            return _ObservedResponseAdapter(delegate, identity_options=adapter.identity_options)
        return _ObservedAdapter(delegate, identity_options=adapter.identity_options)

    def _run(
        self,
        run: dict[str, Any],
        row: Any,
        adapter: _ObservedAdapter,
        credential: SelectedASRCredential | None,
        post_processor: EpisodePostProcessor | None,
    ) -> None:
        """Run an accepted job and always release its adapter resources."""
        try:
            self._run_body(run, row, adapter, credential, post_processor)
        finally:
            adapter.close()
            if self.on_finished is not None:
                try:
                    self.on_finished(int(row["id"]))
                except Exception:  # noqa: BLE001 - retention must not mask the run outcome
                    self.logger.exception("Audio release failed for episode %s", row["id"])

    def _run_body(
        self,
        run: dict[str, Any],
        row: Any,
        adapter: _ObservedAdapter,
        credential: SelectedASRCredential | None,
        post_processor: EpisodePostProcessor | None,
    ) -> None:
        run_id = str(run["id"])
        self.run_store.mark_running(run_id)
        started_ev = row.get("asr_started_event")
        if isinstance(started_ev, threading.Event):
            started_ev.set()
        started = time.monotonic()
        try:
            transcription_config = self.config
            if "asr_language" in row:
                transcription_config = self.config.model_copy(
                    update={
                        "asr": self.config.asr.model_copy(
                            update={"language": str(row.get("asr_language") or "auto")}
                        )
                    }
                )
            audio_ready = bool(row.get("asr_audio_ready", True))
            if not audio_ready:
                audio_path, audio_sha256, audio_duration_seconds = self._prepare_audio(row)
                row = {**dict(row), "audio_path": str(audio_path), "audio_sha256": audio_sha256}
            else:
                audio_path = Path(str(row["audio_path"]))
                audio_sha256 = str(row["audio_sha256"])
                audio_duration_seconds = float(run.get("audio_duration_seconds") or 1.0)
            real_request = ASRTranscriptionRequest(
                audio_path=audio_path,
                audio_sha256=audio_sha256,
                audio_duration_seconds=audio_duration_seconds,
                source_url=row.get("asr_source_url"),
                language=transcription_config.asr.language,
                initial_prompt=build_initial_prompt(dict(row)),
            )
            real_identity = build_asr_job_identity(
                real_request,
                provider=adapter.provider,
                model=adapter.model,
                provider_options=adapter.identity_options,
            )
            if not audio_ready:
                self.run_store.bind_prepared_audio(
                    run_id,
                    identity=real_identity,
                    audio_duration_seconds=audio_duration_seconds,
                )
            active_adapter = self._reusable_adapter(adapter, real_identity, run_id=run_id)
            reused = active_adapter is not adapter
        except InsufficientDiskSpaceError as exc:
            caller_thread = row.get("asr_caller_thread")
            if caller_thread is not None and threading.get_ident() == caller_thread:
                self.run_store.discard_unsubmitted_attempt(run_id)
                inline_errors = row.get("asr_inline_space_error")
                if isinstance(inline_errors, list):
                    inline_errors.append(exc)
                return
            latency_ms = max(0, round((time.monotonic() - started) * 1000))
            self.run_store.complete_failure(
                run_id,
                request_outcome=ASRRequestOutcome.NOT_SUBMITTED.value,
                error_category=ASRErrorCategory.UNKNOWN.value,
                safe_to_failover=False,
                latency_ms=latency_ms,
                error_message="服务器处理空间暂时不足，请稍后重试。本次未启动处理，不会扣除积分。",
                network_request_performed=False,
                audio_uploaded=False,
            )
            return
        except Exception as exc:  # noqa: BLE001 - any pre-submit failure must settle NOT_SUBMITTED
            latency_ms = max(0, round((time.monotonic() - started) * 1000))
            self.run_store.complete_failure(
                run_id,
                request_outcome=ASRRequestOutcome.NOT_SUBMITTED.value,
                error_category=ASRErrorCategory.TRANSIENT.value,
                safe_to_failover=False,
                latency_ms=latency_ms,
                error_message=str(exc)[:600] or type(exc).__name__,
                network_request_performed=False,
                audio_uploaded=False,
            )
            return
        try:
            upload_context = (
                prepare_full_audio_upload(
                    audio_path,
                    self.config.storage.root / ".asr-upload",
                )
                if row.get("asr_prepare_full_upload") and not reused
                else nullcontext(audio_path)
            )
            try:
                with upload_context as upload_path:
                    transcription_row = dict(row)
                    transcription_row["audio_path"] = str(upload_path)
                    result = transcribe_row(
                        transcription_row,
                        self.database,
                        transcription_config,
                        active_adapter,
                        artifact_version=run_id,
                        record_failure_artifacts=False,
                    )
            except FullAudioUploadPreparationError as exc:
                raise ASRProviderError(
                    "Complete audio upload preparation failed before submission",
                    category=ASRErrorCategory.UNKNOWN,
                    request_outcome=ASRRequestOutcome.NOT_SUBMITTED,
                ) from exc
        except ASRProviderError as exc:
            latency_ms = max(0, round((time.monotonic() - started) * 1000))
            safe_to_failover = False
            if credential is not None:
                safe_to_failover = self.provider_store.record_failure(credential.credential_id, exc)
            request_performed = (
                credential is not None
                and exc.request_outcome is not ASRRequestOutcome.NOT_SUBMITTED
            )
            upload_completed = exc.audio_upload_completed
            audio_uploaded = (
                upload_completed
                if upload_completed is not None
                else request_performed and not bool(row.get("asr_source_url"))
            )
            self.run_store.complete_failure(
                run_id,
                request_outcome=exc.request_outcome.value,
                error_category=exc.category.value,
                safe_to_failover=safe_to_failover,
                latency_ms=latency_ms,
                error_message=str(exc),
                network_request_performed=request_performed,
                audio_uploaded=audio_uploaded,
            )
            return
        except Exception as exc:  # noqa: BLE001 - preserve unknown outcome without retry
            latency_ms = max(0, round((time.monotonic() - started) * 1000))
            accepted = active_adapter.transcript is not None
            request_outcome = ASRRequestOutcome.ACCEPTED if accepted else ASRRequestOutcome.UNKNOWN
            if credential is not None and not reused:
                unknown = ASRProviderError(
                    "Episode ASR stopped after an unexpected provider or publication error",
                    category=ASRErrorCategory.UNKNOWN,
                    request_outcome=request_outcome,
                )
                self.provider_store.record_failure(credential.credential_id, unknown)
            performed = credential is not None and not reused and active_adapter.called
            self.run_store.complete_failure(
                run_id,
                request_outcome=(
                    request_outcome.value
                    if credential is not None and not reused
                    else ASRRequestOutcome.NOT_SUBMITTED.value
                ),
                error_category=ASRErrorCategory.UNKNOWN.value,
                safe_to_failover=False,
                latency_ms=latency_ms,
                error_message=str(exc)[:600],
                network_request_performed=performed,
                audio_uploaded=performed and not bool(row.get("asr_source_url")),
            )
            return

        latency_ms = max(0, round((time.monotonic() - started) * 1000))
        transcript = active_adapter.transcript
        request_id_sha256, request_id_hint = _request_id_evidence(
            transcript.request_id if transcript else None
        )
        if credential is not None and not reused:
            self.provider_store.record_success(credential.credential_id)
        capabilities = (
            transcript.capabilities.model_dump()
            if transcript is not None
            else active_adapter.capabilities.model_dump()
        )
        self.run_store.complete_success(
            run_id,
            detected_language=result.language,
            latency_ms=latency_ms,
            provider_request_id_sha256=request_id_sha256,
            provider_request_id_hint=request_id_hint,
            capabilities=capabilities,
            transcript_sha256=hashlib.sha256(result.text.encode("utf-8")).hexdigest(),
            word_count=len(transcript.words) if transcript else 0,
            segment_count=len(result.segments),
            speaker_count=_speaker_count(transcript),
            network_request_performed=credential is not None
            and not reused
            and getattr(adapter.delegate, "network_request_performed", True),
            audio_uploaded=credential is not None
            and not reused
            and adapter.identity_options.get("input_method") == "file_upload",
            complete_job=post_processor is None,
        )
        if post_processor is None:
            return
        try:
            post_processor()
        except Exception as exc:  # noqa: BLE001 - ASR remains successful; pipeline job fails
            self.run_store.complete_processing_job(
                run_id, succeeded=False, error_message=str(exc)[:600]
            )
            return
        self.run_store.complete_processing_job(run_id, succeeded=True)

    @staticmethod
    def _public_start(
        run: dict[str, Any], *, deduplicated: bool, active_reused: bool = False,
        queued_behind_active: bool = False, initial_stage: str | None = None,
    ) -> dict[str, Any]:
        extra = {"stage": initial_stage, "activity": initial_stage} if initial_stage else {}
        return {
            **run, "job_id": str(run["processing_job_id"]), "kind": "ASR_EPISODE_TRANSCRIPTION",
            "deduplicated": deduplicated, "active_reused": active_reused,
            "queued_behind_active": queued_behind_active, **extra,
        }
