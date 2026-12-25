"""Automatic speech recognition providers, normalization, and legacy backends."""

from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRJobIdentity,
    ASRProviderError,
    ASRProviderPort,
    ASRRequestOutcome,
    ASRTranscriptionRequest,
    CanonicalTranscript,
    build_asr_job_identity,
)

__all__ = [
    "ASRCapabilities",
    "ASRJobIdentity",
    "ASRProviderError",
    "ASRProviderPort",
    "ASRRequestOutcome",
    "ASRTranscriptionRequest",
    "CanonicalTranscript",
    "build_asr_job_identity",
]
