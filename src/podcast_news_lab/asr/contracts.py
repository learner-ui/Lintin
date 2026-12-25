from __future__ import annotations

import hashlib
import ipaddress
import json
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Protocol, runtime_checkable
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ASRProviderKind(StrEnum):
    ELEVENLABS = "elevenlabs"
    DEEPINFRA = "deepinfra"
    ASSEMBLYAI = "assemblyai"
    TINGWU = "tingwu"
    LOCAL = "local"


class ASRCapabilities(BaseModel):
    """Capabilities evidenced by this specific transcript, not provider marketing."""

    model_config = ConfigDict(extra="forbid")

    speaker_diarization: bool = False
    word_timestamps: bool = False
    segment_timestamps: bool = False


class CanonicalWord(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    text: str = Field(min_length=1)
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, ge=0)
    speaker: str | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)
    kind: str = "word"

    @field_validator("speaker")
    @classmethod
    def normalize_speaker(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None

    @model_validator(mode="after")
    def valid_timestamp_pair(self) -> CanonicalWord:
        if (self.start_seconds is None) != (self.end_seconds is None):
            raise ValueError("word timestamps must provide both start and end")
        if (
            self.start_seconds is not None
            and self.end_seconds is not None
            and self.end_seconds < self.start_seconds
        ):
            raise ValueError("word end_seconds must be greater than or equal to start_seconds")
        return self


class CanonicalSegment(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(ge=0)
    text: str
    speaker: str | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)

    @field_validator("text")
    @classmethod
    def nonempty_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("segment text must not be empty")
        return value

    @field_validator("speaker")
    @classmethod
    def normalize_speaker(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None

    @model_validator(mode="after")
    def valid_range(self) -> CanonicalSegment:
        if self.end_seconds < self.start_seconds:
            raise ValueError("segment end_seconds must be greater than or equal to start_seconds")
        return self


class CanonicalTranscript(BaseModel):
    """Provider-neutral, loss-minimizing transcript evidence."""

    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    provider: str
    model: str
    request_id: str | None = None
    audio_sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    audio_duration_seconds: float = Field(gt=0)
    language: str | None = None
    text: str
    segments: list[CanonicalSegment] = Field(default_factory=list)
    words: list[CanonicalWord] = Field(default_factory=list)
    capabilities: ASRCapabilities = Field(default_factory=ASRCapabilities)
    timestamp_origin: str | None = None
    model_version: str | None = None

    @field_validator("provider", "model")
    @classmethod
    def nonempty_identifier(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("provider and model must not be empty")
        return normalized

    @field_validator("request_id", "language", "timestamp_origin", "model_version")
    @classmethod
    def normalize_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None

    @field_validator("text")
    @classmethod
    def nonempty_transcript(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("transcript text must not be empty")
        return value

    @model_validator(mode="after")
    def evidence_is_ordered_and_capabilities_match(self) -> CanonicalTranscript:
        previous_segment_start = -1.0
        for segment in self.segments:
            if segment.start_seconds < previous_segment_start:
                raise ValueError("transcript segments must be ordered by start_seconds")
            previous_segment_start = segment.start_seconds

        previous_word_start = -1.0
        timed_words = 0
        has_speaker = False
        for word in self.words:
            has_speaker = has_speaker or word.speaker is not None
            if word.start_seconds is None:
                continue
            if word.start_seconds < previous_word_start:
                raise ValueError("transcript words must be ordered by start_seconds")
            previous_word_start = word.start_seconds
            timed_words += 1

        has_speaker = has_speaker or any(segment.speaker for segment in self.segments)
        if self.capabilities.speaker_diarization != has_speaker:
            raise ValueError("speaker_diarization must match the normalized speaker evidence")
        if self.capabilities.word_timestamps != bool(timed_words):
            raise ValueError("word_timestamps must match the normalized word evidence")
        if self.capabilities.segment_timestamps != bool(self.segments):
            raise ValueError("segment_timestamps must match the normalized segment evidence")
        return self


class ASRTranscriptionRequest(BaseModel):
    """Audio identity and options passed to an ASR provider without credentials."""

    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    audio_path: Path
    audio_sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    audio_duration_seconds: float = Field(gt=0)
    source_url: str | None = Field(default=None, max_length=4096)
    language: str | None = None
    initial_prompt: str | None = Field(default=None, max_length=20_000)

    @field_validator("language")
    @classmethod
    def normalize_language(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized if normalized and normalized != "auto" else None

    @field_validator("source_url")
    @classmethod
    def validate_public_source_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            return None
        parsed = urlsplit(normalized)
        if parsed.scheme.lower() != "https" or not parsed.hostname:
            raise ValueError("source_url must be a public HTTPS URL")
        if parsed.username or parsed.password:
            raise ValueError("source_url must not contain URL credentials")
        hostname = parsed.hostname.lower().rstrip(".")
        if (
            hostname == "localhost"
            or hostname.endswith(".localhost")
            or hostname.endswith(".local")
        ):
            raise ValueError("source_url must be a public HTTPS URL")
        try:
            address = ipaddress.ip_address(hostname)
        except ValueError:
            address = None
        if address is not None and not address.is_global:
            raise ValueError("source_url must be a public HTTPS URL")
        return normalized


class ASRJobIdentity(BaseModel):
    """Credential-free identity for one provider/model/config transcription attempt."""

    model_config = ConfigDict(extra="forbid")

    job_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    audio_sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")
    provider: str
    model: str
    config_sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


JSONScalar = str | bool | int | float | None


def build_asr_job_identity(
    request: ASRTranscriptionRequest,
    *,
    provider: str,
    model: str,
    provider_options: Mapping[str, JSONScalar] | None = None,
) -> ASRJobIdentity:
    """Hash request semantics without allowing credentials into the identity."""

    normalized_provider = provider.strip()
    normalized_model = model.strip()
    if not normalized_provider or not normalized_model:
        raise ValueError("provider and model must not be empty")

    options = dict(provider_options or {})
    forbidden_names = {
        "api_key",
        "authorization",
        "credential",
        "key",
        "secret",
        "token",
        "xi_api_key",
    }
    normalized_names = {name.strip().lower().replace("-", "_") for name in options}
    credential_suffixes = (
        "_api_key",
        "_credential",
        "_credential_id",
        "_secret",
        "_token",
    )
    if normalized_names & forbidden_names or any(
        name.endswith(credential_suffixes) for name in normalized_names
    ):
        raise ValueError("ASR job identity options must not contain credentials")

    prompt = request.initial_prompt or ""
    config_payload = {
        "language": request.language,
        "initial_prompt_sha256": hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
        "provider_options": options,
    }
    config_bytes = json.dumps(
        config_payload,
        allow_nan=False,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    config_sha256 = hashlib.sha256(config_bytes).hexdigest()
    job_bytes = json.dumps(
        {
            "audio_sha256": request.audio_sha256.lower(),
            "config_sha256": config_sha256,
            "model": normalized_model,
            "provider": normalized_provider,
        },
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return ASRJobIdentity(
        job_id=hashlib.sha256(job_bytes).hexdigest(),
        audio_sha256=request.audio_sha256.lower(),
        provider=normalized_provider,
        model=normalized_model,
        config_sha256=config_sha256,
    )


class ASRErrorCategory(StrEnum):
    AUTHENTICATION = "authentication"
    RATE_LIMITED = "rate_limited"
    INVALID_REQUEST = "invalid_request"
    TRANSIENT = "transient"
    PROVIDER_FAILURE = "provider_failure"
    CANCELLED = "cancelled"
    UNKNOWN = "unknown"


class ASRRequestOutcome(StrEnum):
    NOT_SUBMITTED = "not_submitted"
    REJECTED = "rejected"
    ACCEPTED = "accepted"
    UNKNOWN = "unknown"


class ASRProviderError(RuntimeError):
    """Typed failure carrying the minimum information required for safe failover."""

    def __init__(
        self,
        message: str,
        *,
        category: ASRErrorCategory,
        request_outcome: ASRRequestOutcome,
        retry_after_seconds: float | None = None,
        upload_bytes_read: int | None = None,
        upload_bytes_total: int | None = None,
    ) -> None:
        super().__init__(message)
        self.category = category
        self.request_outcome = request_outcome
        self.retry_after_seconds = retry_after_seconds
        self.upload_bytes_read = upload_bytes_read
        self.upload_bytes_total = upload_bytes_total

    @property
    def audio_upload_completed(self) -> bool | None:
        if self.upload_bytes_read is None or self.upload_bytes_total is None:
            return None
        return self.upload_bytes_total > 0 and self.upload_bytes_read >= self.upload_bytes_total

    @property
    def safe_to_failover(self) -> bool:
        failover_categories = {
            ASRErrorCategory.AUTHENTICATION,
            ASRErrorCategory.RATE_LIMITED,
            ASRErrorCategory.TRANSIENT,
            ASRErrorCategory.PROVIDER_FAILURE,
        }
        safe_outcomes = {
            ASRRequestOutcome.NOT_SUBMITTED,
            ASRRequestOutcome.REJECTED,
        }
        return self.category in failover_categories and self.request_outcome in safe_outcomes


@dataclass(frozen=True)
class ASRProviderResponse:
    """Completed provider response kept separate from the canonical domain DTO."""

    transcript: CanonicalTranscript
    raw_body: bytes
    media_type: str

    def __post_init__(self) -> None:
        if not self.raw_body:
            raise ValueError("provider response body must not be empty")
        if not self.media_type.strip():
            raise ValueError("provider response media type must not be empty")


@runtime_checkable
class ASRProviderPort(Protocol):
    provider: str
    model: str
    capabilities: ASRCapabilities

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        """Transcribe one audio artifact without exposing provider credentials."""


@runtime_checkable
class ASRProviderResponsePort(Protocol):
    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse:
        """Return canonical evidence plus a controlled raw response artifact."""
