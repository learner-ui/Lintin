from __future__ import annotations

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRProviderKind,
    ASRTranscriptionRequest,
    CanonicalTranscript,
)
from podcast_news_lab.asr.normalizer import canonical_from_transcript_result


class LocalASRAdapter:
    """Expose an existing local ASR backend through the provider-neutral port."""

    provider = ASRProviderKind.LOCAL.value
    capabilities = ASRCapabilities(segment_timestamps=True)

    def __init__(self, backend: ASRBackend) -> None:
        self.backend = backend
        self.model = backend.model

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        result = self.backend.transcribe(
            request.audio_path,
            request.language or "auto",
            request.initial_prompt,
        )
        return canonical_from_transcript_result(result, request, provider=self.provider)
