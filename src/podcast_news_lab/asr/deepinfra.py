from __future__ import annotations

import json
import mimetypes
from collections.abc import Mapping
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderKind,
    ASRProviderResponse,
    ASRRequestOutcome,
    ASRTranscriptionRequest,
    CanonicalSegment,
    CanonicalTranscript,
    CanonicalWord,
)

DEEPINFRA_BASE_URL = "https://api.deepinfra.com/v1/inference"
DEEPINFRA_MODEL = "Qwen/Qwen3-ASR-1.7B"


def _optional_float(value: Any) -> float | None:
    if value is None:
        return None
    return float(value)


def _normalize_words(raw_words: Any) -> list[CanonicalWord]:
    if raw_words is None:
        return []
    if not isinstance(raw_words, list):
        raise ValueError("DeepInfra words must be a list")
    words: list[CanonicalWord] = []
    for item in raw_words:
        if not isinstance(item, Mapping):
            raise ValueError("DeepInfra word entries must be objects")
        text = str(item.get("text") or "")
        if not text:
            continue
        words.append(
            CanonicalWord(
                text=text,
                start_seconds=_optional_float(item.get("start")),
                end_seconds=_optional_float(item.get("end")),
                confidence=_optional_float(item.get("confidence")),
            )
        )
    return words


def _normalize_segments(raw_segments: Any) -> list[CanonicalSegment]:
    if raw_segments is None:
        return []
    if not isinstance(raw_segments, list):
        raise ValueError("DeepInfra segments must be a list")
    segments: list[CanonicalSegment] = []
    for item in raw_segments:
        if not isinstance(item, Mapping):
            raise ValueError("DeepInfra segment entries must be objects")
        text = str(item.get("text") or "")
        if not text.strip():
            continue
        segments.append(
            CanonicalSegment(
                start_seconds=float(item["start"]),
                end_seconds=float(item["end"]),
                text=text,
                confidence=_optional_float(item.get("confidence")),
            )
        )
    return segments


def normalize_deepinfra_transcript(
    raw: Mapping[str, Any],
    request: ASRTranscriptionRequest,
    *,
    requested_model: str = DEEPINFRA_MODEL,
) -> CanonicalTranscript:
    """Normalize the documented DeepInfra ASR response without inventing evidence."""

    words = _normalize_words(raw.get("words"))
    segments = _normalize_segments(raw.get("segments"))
    text = str(raw.get("text") or "")
    if not text.strip():
        text = "".join(word.text for word in words)
    return CanonicalTranscript(
        provider=ASRProviderKind.DEEPINFRA.value,
        model=requested_model,
        request_id=raw.get("request_id"),
        audio_sha256=request.audio_sha256,
        audio_duration_seconds=request.audio_duration_seconds,
        language=raw.get("language"),
        text=text,
        segments=segments,
        words=words,
        capabilities=ASRCapabilities(
            speaker_diarization=False,
            word_timestamps=any(word.start_seconds is not None for word in words),
            segment_timestamps=bool(segments),
        ),
        timestamp_origin="provider_segment",
    )


def _retry_after_seconds(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return max(0.0, float(value))
    except ValueError:
        pass
    try:
        retry_at = parsedate_to_datetime(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if retry_at.tzinfo is None:
        retry_at = retry_at.replace(tzinfo=UTC)
    return max(0.0, (retry_at - datetime.now(UTC)).total_seconds())


def _status_error(response: httpx.Response) -> ASRProviderError:
    status = response.status_code
    if status in {401, 403}:
        category = ASRErrorCategory.AUTHENTICATION
        outcome = ASRRequestOutcome.REJECTED
    elif status == 429:
        category = ASRErrorCategory.RATE_LIMITED
        outcome = ASRRequestOutcome.REJECTED
    elif status in {400, 404, 413, 415, 422}:
        category = ASRErrorCategory.INVALID_REQUEST
        outcome = ASRRequestOutcome.REJECTED
    elif status == 402:
        category = ASRErrorCategory.PROVIDER_FAILURE
        outcome = ASRRequestOutcome.REJECTED
    elif status in {408, 425} or status >= 500:
        category = ASRErrorCategory.PROVIDER_FAILURE
        outcome = ASRRequestOutcome.UNKNOWN
    else:
        category = ASRErrorCategory.UNKNOWN
        outcome = ASRRequestOutcome.REJECTED if 400 <= status < 500 else ASRRequestOutcome.UNKNOWN
    return ASRProviderError(
        f"DeepInfra speech-to-text returned HTTP {status}",
        category=category,
        request_outcome=outcome,
        retry_after_seconds=_retry_after_seconds(response.headers.get("Retry-After")),
    )


class DeepInfraASRAdapter:
    """DeepInfra Qwen ASR adapter with one synchronous request and no retry."""

    provider = ASRProviderKind.DEEPINFRA.value
    capabilities = ASRCapabilities(
        speaker_diarization=False,
        word_timestamps=True,
        segment_timestamps=True,
    )

    def __init__(
        self,
        api_key: str,
        *,
        model: str = DEEPINFRA_MODEL,
        base_url: str = DEEPINFRA_BASE_URL,
        timeout_seconds: float = 300.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not api_key.strip():
            raise ValueError("DeepInfra API key must not be empty")
        if not model.strip():
            raise ValueError("DeepInfra model must not be empty")
        self.model = model.strip()
        normalized_base = base_url.rstrip("/")
        model_path = f"/{self.model}"
        self._endpoint = (
            normalized_base
            if normalized_base.endswith(model_path)
            else normalized_base + model_path
        )
        self._api_key = api_key
        self._client = httpx.Client(
            timeout=httpx.Timeout(timeout_seconds, connect=15.0),
            transport=transport,
            follow_redirects=False,
        )

    def close(self) -> None:
        """Release the HTTP connection pool owned by this adapter."""

        self._client.close()

    def __enter__(self) -> DeepInfraASRAdapter:
        return self

    def __exit__(self, exc_type: object, exc_value: object, traceback: object) -> None:
        self.close()

    @property
    def identity_options(self) -> Mapping[str, str | bool]:
        return {"input_method": "multipart_audio", "file_upload": True}

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        return self.transcribe_with_response(request).transcript

    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse:
        # Official request and response contract:
        # https://deepinfra.com/Qwen/Qwen3-ASR-1.7B/api
        mime_type = mimetypes.guess_type(request.audio_path.name)[0] or "application/octet-stream"
        try:
            with request.audio_path.open("rb") as audio:
                response = self._client.post(
                    self._endpoint,
                    headers={"Authorization": f"bearer {self._api_key}"},
                    files={"audio": (request.audio_path.name, audio, mime_type)},
                )
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            raise ASRProviderError(
                "DeepInfra connection failed before submission",
                category=ASRErrorCategory.TRANSIENT,
                request_outcome=ASRRequestOutcome.NOT_SUBMITTED,
            ) from exc
        except (
            httpx.ReadError,
            httpx.ReadTimeout,
            httpx.RemoteProtocolError,
            httpx.WriteError,
            httpx.WriteTimeout,
        ) as exc:
            raise ASRProviderError(
                "DeepInfra request outcome is unknown after transport failure",
                category=ASRErrorCategory.TRANSIENT,
                request_outcome=ASRRequestOutcome.UNKNOWN,
            ) from exc
        except httpx.RequestError as exc:
            raise ASRProviderError(
                "DeepInfra request outcome is unknown after transport failure",
                category=ASRErrorCategory.UNKNOWN,
                request_outcome=ASRRequestOutcome.UNKNOWN,
            ) from exc

        if not response.is_success:
            raise _status_error(response)
        raw_body = response.content
        try:
            payload = json.loads(raw_body)
            if not isinstance(payload, Mapping):
                raise ValueError("response JSON must be an object")
            transcript = normalize_deepinfra_transcript(
                payload,
                request,
                requested_model=self.model,
            )
        except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
            raise ASRProviderError(
                "DeepInfra accepted the request but returned an invalid transcript response",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=ASRRequestOutcome.ACCEPTED,
            ) from exc
        return ASRProviderResponse(
            transcript=transcript,
            raw_body=raw_body,
            media_type=response.headers.get("Content-Type", "application/json"),
        )
