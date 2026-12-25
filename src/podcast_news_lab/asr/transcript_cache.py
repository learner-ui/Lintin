"""Reuse verified canonical ASR transcripts matching audio SHA-256, model, and config."""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from podcast_news_lab.asr.contracts import (
    ASRJobIdentity,
    ASRProviderPort,
    ASRProviderResponse,
    ASRTranscriptionRequest,
    CanonicalTranscript,
    JSONScalar,
)
from podcast_news_lab.asr.run_store import ASRRunStore


class CachedTranscriptDelegate:
    """Replay a verified canonical transcript without contacting an upstream ASR provider."""

    network_request_performed = False

    def __init__(
        self,
        *,
        provider: str,
        model: str,
        capabilities: Any,
        identity_options: Mapping[str, JSONScalar],
        transcript: CanonicalTranscript,
    ) -> None:
        self.provider = provider
        self.model = model
        self.capabilities = capabilities
        self.identity_options = dict(identity_options)
        self._transcript = transcript

    def transcribe(self, _request: ASRTranscriptionRequest) -> CanonicalTranscript:
        return self._transcript


class CachedResponseDelegate(CachedTranscriptDelegate):
    def __init__(
        self,
        *,
        provider: str,
        model: str,
        capabilities: Any,
        identity_options: Mapping[str, JSONScalar],
        response: ASRProviderResponse,
    ) -> None:
        super().__init__(
            provider=provider,
            model=model,
            capabilities=capabilities,
            identity_options=identity_options,
            transcript=response.transcript,
        )
        self._response = response

    def transcribe_with_response(self, _request: ASRTranscriptionRequest) -> ASRProviderResponse:
        return self._response


def find_cached_transcript_delegate(
    run_store: ASRRunStore,
    transcripts_dir: Path,
    *,
    identity: ASRJobIdentity,
    run_id: str,
    provider: str,
    model: str,
    capabilities: Any,
    identity_options: Mapping[str, JSONScalar],
) -> ASRProviderPort | None:
    donor = run_store.find_succeeded_by_identity(identity, exclude_run_id=run_id)
    if donor is None or donor.get("episode_id") is None:
        return None
    stem = f"{int(donor['episode_id'])}.{donor['id']}"
    canonical_path = transcripts_dir / f"{stem}.canonical.json"
    if not canonical_path.is_file():
        return None
    try:
        payload = json.loads(canonical_path.read_text(encoding="utf-8"))
        cached = CanonicalTranscript.model_validate(payload["transcript"])
        if cached.audio_sha256.lower() != identity.audio_sha256.lower():
            return None
        raw_path = transcripts_dir / f"{stem}.provider-response.json"
        if raw_path.is_file():
            return CachedResponseDelegate(
                provider=provider,
                model=model,
                capabilities=capabilities,
                identity_options=identity_options,
                response=ASRProviderResponse(
                    transcript=cached,
                    raw_body=raw_path.read_bytes(),
                    media_type="application/json",
                ),
            )
        return CachedTranscriptDelegate(
            provider=provider,
            model=model,
            capabilities=capabilities,
            identity_options=identity_options,
            transcript=cached,
        )
    except (OSError, ValueError, KeyError, TypeError):
        return None
