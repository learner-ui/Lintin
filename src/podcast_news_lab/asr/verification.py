from __future__ import annotations

import hashlib
import shutil
import subprocess
import tempfile
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import AbstractContextManager, contextmanager
from pathlib import Path
from typing import Protocol, TypeAlias

from podcast_news_lab.asr.assemblyai import AssemblyAIASRAdapter
from podcast_news_lab.asr.contracts import (
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderKind,
    ASRProviderResponse,
    ASRRequestOutcome,
    ASRTranscriptionRequest,
    JSONScalar,
    build_asr_job_identity,
)
from podcast_news_lab.asr.deepinfra import DeepInfraASRAdapter
from podcast_news_lab.asr.elevenlabs import ElevenLabsASRAdapter
from podcast_news_lab.asr.provider_lifecycle import close_asr_adapter
from podcast_news_lab.asr.provider_store import (
    ASRCredentialUnavailable,
    ASRProviderStore,
    SelectedASRCredential,
)
from podcast_news_lab.asr.run_store import ASRRunStore
from podcast_news_lab.asr.tingwu import TingwuASRAdapter
from podcast_news_lab.download.integrity import probe_audio, sha256_file

VERIFICATION_LANGUAGE = "zh"
VERIFICATION_TEXT = "这是系统生成的虚构语音，只用于测试转录接口。"
MAX_VERIFICATION_DURATION_SECONDS = 30.0
MAX_VERIFICATION_AUDIO_BYTES = 5 * 1024 * 1024


class ASRVerificationError(ValueError):
    pass


class ASRPaymentConfirmationRequired(ASRVerificationError):
    pass


class VerificationASRAdapter(Protocol):
    provider: str
    model: str
    identity_options: Mapping[str, JSONScalar]

    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse: ...


VerificationAudioFactory: TypeAlias = Callable[[], AbstractContextManager[Path]]
ASRVerificationAdapterFactory: TypeAlias = Callable[[SelectedASRCredential], VerificationASRAdapter]


@contextmanager
def system_verification_audio() -> Iterator[Path]:
    """Yield a short synthetic Chinese sample and always remove it afterwards."""

    say = shutil.which("say")
    ffmpeg = shutil.which("ffmpeg")
    if not say or not ffmpeg:
        raise ASRVerificationError(
            "Safe verification audio generation requires macOS say and ffmpeg"
        )
    with tempfile.TemporaryDirectory(prefix="pnlab-asr-verification-") as directory:
        root = Path(directory)
        source = root / "synthetic.aiff"
        output = root / "synthetic.wav"
        spoken = subprocess.run(
            [say, "-v", "Ting-Ting", "-r", "190", "-o", str(source), VERIFICATION_TEXT],
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
        if spoken.returncode != 0 or not source.is_file():
            raise ASRVerificationError("Could not generate the safe ASR verification sample")
        converted = subprocess.run(
            [
                ffmpeg,
                "-v",
                "error",
                "-i",
                str(source),
                "-map_metadata",
                "-1",
                "-fflags",
                "+bitexact",
                "-flags:a",
                "+bitexact",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
                str(output),
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
        if converted.returncode != 0 or not output.is_file():
            raise ASRVerificationError("Could not normalize the safe ASR verification sample")
        yield output


def default_verification_adapter(
    credential: SelectedASRCredential,
) -> VerificationASRAdapter:
    if credential.provider_type == ASRProviderKind.ELEVENLABS.value:
        return ElevenLabsASRAdapter(
            credential.api_key,
            model=credential.model,
            base_url=credential.base_url,
        )
    if credential.provider_type == ASRProviderKind.DEEPINFRA.value:
        return DeepInfraASRAdapter(
            credential.api_key,
            model=credential.model,
            base_url=credential.base_url,
        )
    if credential.provider_type == ASRProviderKind.ASSEMBLYAI.value:
        return AssemblyAIASRAdapter(
            credential.api_key,
            model=credential.model,
            base_url=credential.base_url,
        )
    if credential.provider_type == ASRProviderKind.TINGWU.value:
        return TingwuASRAdapter(
            credential.access_key_id,
            credential.access_key_secret,
            credential.app_key,
            credential.oss_bucket,
            model=credential.model,
        )
    raise ASRVerificationError("This ASR provider does not support paid verification yet")


def _request_id_evidence(request_id: str | None) -> tuple[str | None, str | None]:
    if not request_id:
        return None, None
    digest = hashlib.sha256(request_id.encode("utf-8")).hexdigest()
    return digest, f"…{request_id[-6:]}"


def _speaker_count(response: ASRProviderResponse) -> int:
    speakers = {
        speaker
        for speaker in [
            *(word.speaker for word in response.transcript.words),
            *(segment.speaker for segment in response.transcript.segments),
        ]
        if speaker
    }
    return len(speakers)


class ASRVerificationService:
    """Run one explicitly confirmed, non-retrying paid ASR verification."""

    def __init__(
        self,
        provider_store: ASRProviderStore,
        run_store: ASRRunStore,
        *,
        audio_factory: VerificationAudioFactory = system_verification_audio,
        adapter_factory: ASRVerificationAdapterFactory = default_verification_adapter,
    ) -> None:
        self.provider_store = provider_store
        self.run_store = run_store
        self.audio_factory = audio_factory
        self.adapter_factory = adapter_factory

    def verify(
        self,
        profile_id: int,
        *,
        confirm_paid: bool,
        confirmation_id: str,
    ) -> dict:
        if not confirm_paid:
            raise ASRPaymentConfirmationRequired(
                "Paid ASR verification requires explicit confirmation"
            )
        existing = self.run_store.get_by_confirmation(confirmation_id)
        if existing is not None:
            return {**existing, "deduplicated": True}

        profile = self.provider_store.get_profile(profile_id)
        if profile["provider_type"] == ASRProviderKind.LOCAL.value:
            raise ASRVerificationError("Local ASR does not require paid verification")
        if profile["adapter_status"] != "available":
            raise ASRVerificationError("This ASR provider adapter is not implemented yet")

        try:
            credential = self.provider_store.select_verification_credential(
                profile_id,
                required_capabilities=frozenset({"transcription"}),
            )
        except ASRCredentialUnavailable as exc:
            raise ASRVerificationError(str(exc)) from exc

        with self.audio_factory() as audio_path:
            probe = probe_audio(audio_path)
            if probe.duration_seconds > MAX_VERIFICATION_DURATION_SECONDS:
                raise ASRVerificationError("ASR verification audio exceeds the 30 second limit")
            if probe.size_bytes > MAX_VERIFICATION_AUDIO_BYTES:
                raise ASRVerificationError("ASR verification audio exceeds the 5 MB limit")
            adapter = self.adapter_factory(credential)
            try:
                request = ASRTranscriptionRequest(
                    audio_path=audio_path,
                    audio_sha256=sha256_file(audio_path),
                    audio_duration_seconds=probe.duration_seconds,
                    language=VERIFICATION_LANGUAGE,
                )
                identity = build_asr_job_identity(
                    request,
                    provider=adapter.provider,
                    model=adapter.model,
                    provider_options=adapter.identity_options,
                )
                run, created = self.run_store.create_attempt(
                    identity=identity,
                    confirmation_id=confirmation_id,
                    profile_id=profile_id,
                    credential_id=credential.credential_id,
                    requested_language=request.language,
                    audio_duration_seconds=request.audio_duration_seconds,
                )
                if not created:
                    return {**run, "deduplicated": True}

                self.provider_store.mark_credential_selected(credential.credential_id)
                self.run_store.mark_running(run["id"])
                started = time.monotonic()
                try:
                    response = adapter.transcribe_with_response(request)
                except ASRProviderError as exc:
                    latency_ms = max(0, round((time.monotonic() - started) * 1000))
                    safe_to_failover = self.provider_store.record_failure(
                        credential.credential_id, exc
                    )
                    failed = self.run_store.complete_failure(
                        run["id"],
                        request_outcome=exc.request_outcome.value,
                        error_category=exc.category.value,
                        safe_to_failover=safe_to_failover,
                        latency_ms=latency_ms,
                        error_message=str(exc),
                    )
                    return {**failed, "deduplicated": False}
                except Exception:
                    latency_ms = max(0, round((time.monotonic() - started) * 1000))
                    unknown = ASRProviderError(
                        "ASR verification stopped after an unexpected provider error",
                        category=ASRErrorCategory.UNKNOWN,
                        request_outcome=ASRRequestOutcome.UNKNOWN,
                    )
                    self.provider_store.record_failure(credential.credential_id, unknown)
                    failed = self.run_store.complete_failure(
                        run["id"],
                        request_outcome=unknown.request_outcome.value,
                        error_category=unknown.category.value,
                        safe_to_failover=False,
                        latency_ms=latency_ms,
                        error_message=str(unknown),
                    )
                    return {**failed, "deduplicated": False}

                latency_ms = max(0, round((time.monotonic() - started) * 1000))
                transcript = response.transcript
                request_id_sha256, request_id_hint = _request_id_evidence(transcript.request_id)
                self.provider_store.record_success(credential.credential_id)
                succeeded = self.run_store.complete_success(
                    run["id"],
                    detected_language=transcript.language,
                    latency_ms=latency_ms,
                    provider_request_id_sha256=request_id_sha256,
                    provider_request_id_hint=request_id_hint,
                    capabilities=transcript.capabilities.model_dump(),
                    transcript_sha256=hashlib.sha256(transcript.text.encode("utf-8")).hexdigest(),
                    word_count=len(transcript.words),
                    segment_count=len(transcript.segments),
                    speaker_count=_speaker_count(response),
                )
                return {**succeeded, "deduplicated": False}
            finally:
                close_asr_adapter(adapter)
