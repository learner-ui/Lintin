from __future__ import annotations

import json
import mimetypes
import re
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
from podcast_news_lab.asr.transport_audio import (
    UploadProgressReader,
    safe_transport_error_message,
)

ELEVENLABS_BASE_URL = "https://api.elevenlabs.io/v1"
ELEVENLABS_MODEL = "scribe_v2"

_ERROR_DETAIL_LIMIT = 320
_ERROR_RESPONSE_LIMIT = 32 * 1024
_URL_PATTERN = re.compile(r"https?://[^\s\"'<>]+", re.IGNORECASE)
_CONNECT_TIMEOUT_SECONDS = 15.0
_WRITE_TIMEOUT_SECONDS = 15 * 60.0
_READ_TIMEOUT_SECONDS = 30 * 60.0
_POOL_TIMEOUT_SECONDS = 15.0


def _optional_float(value: Any) -> float | None:
    if value is None:
        return None
    return float(value)


def _word_kind(value: Any) -> str:
    normalized = str(value or "word").strip().lower()
    return normalized or "word"


def _normalize_words(raw_words: Any) -> list[CanonicalWord]:
    if raw_words is None:
        return []
    if not isinstance(raw_words, list):
        raise ValueError("ElevenLabs words must be a list")
    words: list[CanonicalWord] = []
    for item in raw_words:
        if not isinstance(item, Mapping):
            raise ValueError("ElevenLabs word entries must be objects")
        text = str(item.get("text") or "")
        if not text:
            continue
        words.append(
            CanonicalWord(
                text=text,
                start_seconds=_optional_float(item.get("start")),
                end_seconds=_optional_float(item.get("end")),
                speaker=item.get("speaker_id"),
                confidence=_optional_float(item.get("confidence")),
                kind=_word_kind(item.get("type")),
            )
        )
    return words


def _speaker_segments(words: list[CanonicalWord]) -> list[CanonicalSegment]:
    segments: list[CanonicalSegment] = []
    current: list[CanonicalWord] = []
    current_speaker: str | None = None

    def flush() -> None:
        nonlocal current
        timed = [word for word in current if word.start_seconds is not None]
        text = "".join(word.text for word in current).strip()
        if text and timed:
            start = timed[0].start_seconds
            end = timed[-1].end_seconds
            if start is not None and end is not None and end > start:
                segments.append(
                    CanonicalSegment(
                        start_seconds=start,
                        end_seconds=end,
                        text=text,
                        speaker=current_speaker,
                    )
                )
        current = []

    for word in words:
        word_speaker = word.speaker or current_speaker
        if current and word_speaker != current_speaker and word_speaker is not None:
            flush()
        if not current:
            current_speaker = word_speaker
        current.append(word)
    flush()
    return segments


def normalize_elevenlabs_transcript(
    raw: Mapping[str, Any],
    request: ASRTranscriptionRequest,
    *,
    requested_model: str = "scribe_v2",
) -> CanonicalTranscript:
    """Normalize a completed ElevenLabs response without modifying spoken content."""

    words = _normalize_words(raw.get("words"))
    segments = _speaker_segments(words)
    text = str(raw.get("text") or "")
    if not text.strip():
        text = "".join(word.text for word in words)
    has_speaker = any(word.speaker for word in words) or any(
        segment.speaker for segment in segments
    )
    has_word_timestamps = any(word.start_seconds is not None for word in words)
    return CanonicalTranscript(
        provider=ASRProviderKind.ELEVENLABS.value,
        model=str(raw.get("model_id") or requested_model),
        request_id=raw.get("transcription_id"),
        audio_sha256=request.audio_sha256,
        audio_duration_seconds=request.audio_duration_seconds,
        language=raw.get("language_code"),
        text=text,
        segments=segments,
        words=words,
        capabilities=ASRCapabilities(
            speaker_diarization=has_speaker,
            word_timestamps=has_word_timestamps,
            segment_timestamps=bool(segments),
        ),
        timestamp_origin="provider_word",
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


def _safe_provider_text(value: Any, *, secrets: tuple[str, ...] = ()) -> str:
    text = " ".join(str(value or "").split())
    text = _URL_PATTERN.sub("[redacted-url]", text)
    for secret in secrets:
        if secret:
            text = text.replace(secret, "[redacted-secret]")
    return text[:_ERROR_DETAIL_LIMIT]


def _provider_error_detail(
    response: httpx.Response,
    *,
    secrets: tuple[str, ...] = (),
) -> str | None:
    if not response.content or len(response.content) > _ERROR_RESPONSE_LIMIT:
        return None
    try:
        payload = response.json()
    except (json.JSONDecodeError, ValueError):
        return None
    if not isinstance(payload, Mapping):
        return None
    detail = payload.get("detail")
    detail_mapping = detail if isinstance(detail, Mapping) else payload
    code = next(
        (
            _safe_provider_text(detail_mapping.get(name), secrets=secrets)
            for name in ("code", "type", "status")
            if detail_mapping.get(name)
        ),
        "",
    )
    message_value = next(
        (
            detail_mapping.get(name)
            for name in ("message", "error")
            if detail_mapping.get(name) and not isinstance(detail_mapping.get(name), Mapping)
        ),
        "",
    )
    message = _safe_provider_text(message_value, secrets=secrets)
    request_id_value = next(
        (
            payload.get(name) or detail_mapping.get(name)
            for name in ("request_id", "requestId", "request-id")
            if payload.get(name) or detail_mapping.get(name)
        ),
        response.headers.get("request-id") or response.headers.get("x-request-id"),
    )
    request_id = _safe_provider_text(request_id_value, secrets=secrets)
    request_hint = f"request …{request_id[-6:]}" if request_id else ""
    parts = [part for part in (code, message, request_hint) if part]
    if not parts:
        return None
    return "; ".join(dict.fromkeys(parts))[:_ERROR_DETAIL_LIMIT]


def _status_error(response: httpx.Response, *, api_key: str = "") -> ASRProviderError:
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
    elif status in {408, 425} or status >= 500:
        category = ASRErrorCategory.PROVIDER_FAILURE
        outcome = ASRRequestOutcome.UNKNOWN
    else:
        category = ASRErrorCategory.UNKNOWN
        outcome = ASRRequestOutcome.REJECTED if 400 <= status < 500 else ASRRequestOutcome.UNKNOWN
    message = f"ElevenLabs speech-to-text returned HTTP {status}"
    if detail := _provider_error_detail(response, secrets=(api_key,)):
        message = f"{message}: {detail}"
    return ASRProviderError(
        message,
        category=category,
        request_outcome=outcome,
        retry_after_seconds=_retry_after_seconds(response.headers.get("Retry-After")),
    )


class ElevenLabsASRAdapter:
    """ElevenLabs Scribe adapter with no automatic retry or credential failover."""

    provider = ASRProviderKind.ELEVENLABS.value
    capabilities = ASRCapabilities(
        speaker_diarization=True,
        word_timestamps=True,
        segment_timestamps=True,
    )

    def __init__(
        self,
        api_key: str,
        *,
        model: str = ELEVENLABS_MODEL,
        base_url: str = ELEVENLABS_BASE_URL,
        timeout_seconds: float = _READ_TIMEOUT_SECONDS,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        if not api_key.strip():
            raise ValueError("ElevenLabs API key must not be empty")
        if not model.strip():
            raise ValueError("ElevenLabs model must not be empty")
        self.model = model.strip()
        self._api_key = api_key
        normalized_base_url = base_url.rstrip("/")
        self._endpoint = f"{normalized_base_url}/speech-to-text"
        # HTTPX enables HTTP/2 explicitly when the optional h2 dependency is installed.
        # https://www.python-httpx.org/http2/
        self._client = httpx.Client(
            timeout=httpx.Timeout(
                connect=_CONNECT_TIMEOUT_SECONDS,
                write=_WRITE_TIMEOUT_SECONDS,
                read=timeout_seconds,
                pool=_POOL_TIMEOUT_SECONDS,
            ),
            transport=transport,
            follow_redirects=False,
            http2=True,
        )

    def close(self) -> None:
        """Release the HTTP connection pool owned by this adapter."""

        self._client.close()

    def __enter__(self) -> ElevenLabsASRAdapter:
        return self

    def __exit__(self, exc_type: object, exc_value: object, traceback: object) -> None:
        self.close()

    @property
    def identity_options(self) -> Mapping[str, str | bool]:
        return {
            "diarize": True,
            "tag_audio_events": False,
            "timestamps_granularity": "word",
            "use_multi_channel": False,
        }

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        return self.transcribe_with_response(request).transcript

    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse:
        # Official request contract:
        # https://elevenlabs.io/docs/api-reference/speech-to-text/convert
        # Do not infer Scribe minutes from /user/subscription character credits or
        # from the ElevenLabs web UI. The STT endpoint enforces its own plan quota.
        mime_type = mimetypes.guess_type(request.audio_path.name)[0] or "application/octet-stream"
        data = {
            "model_id": self.model,
            "diarize": "true",
            "timestamps_granularity": "word",
            "tag_audio_events": "false",
            "use_multi_channel": "false",
        }
        if request.language:
            data["language_code"] = request.language
        headers = {
            "Accept": "application/json",
            "xi-api-key": self._api_key,
        }
        if request.audio_duration_seconds and request.audio_duration_seconds > 0:
            headers["x-audio-duration"] = str(round(request.audio_duration_seconds, 2))
        upload: UploadProgressReader | None = None
        try:
            if request.source_url:
                response = self._client.post(
                    self._endpoint,
                    headers=headers,
                    data=data,
                    files={"source_url": (None, request.source_url)},
                )
            else:
                with request.audio_path.open("rb") as audio:
                    upload = UploadProgressReader(audio, request.audio_path)
                    response = self._client.post(
                        self._endpoint,
                        headers=headers,
                        data=data,
                        files={"file": (request.audio_path.name, upload, mime_type)},
                    )
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            raise ASRProviderError(
                safe_transport_error_message(
                    "ElevenLabs connection failed before submission",
                    exc,
                    secrets=(self._api_key,),
                    upload=upload,
                ),
                category=ASRErrorCategory.TRANSIENT,
                request_outcome=ASRRequestOutcome.NOT_SUBMITTED,
                upload_bytes_read=upload.bytes_read if upload else None,
                upload_bytes_total=upload.bytes_total if upload else None,
            ) from exc
        except (
            httpx.ReadError,
            httpx.ReadTimeout,
            httpx.RemoteProtocolError,
            httpx.WriteError,
            httpx.WriteTimeout,
        ) as exc:
            raise ASRProviderError(
                safe_transport_error_message(
                    "ElevenLabs request outcome is unknown after transport failure",
                    exc,
                    secrets=(self._api_key,),
                    upload=upload,
                ),
                category=ASRErrorCategory.TRANSIENT,
                request_outcome=ASRRequestOutcome.UNKNOWN,
                upload_bytes_read=upload.bytes_read if upload else None,
                upload_bytes_total=upload.bytes_total if upload else None,
            ) from exc
        except httpx.RequestError as exc:
            raise ASRProviderError(
                safe_transport_error_message(
                    "ElevenLabs request outcome is unknown after transport failure",
                    exc,
                    secrets=(self._api_key,),
                    upload=upload,
                ),
                category=ASRErrorCategory.UNKNOWN,
                request_outcome=ASRRequestOutcome.UNKNOWN,
                upload_bytes_read=upload.bytes_read if upload else None,
                upload_bytes_total=upload.bytes_total if upload else None,
            ) from exc

        if not response.is_success:
            raise _status_error(response, api_key=self._api_key)
        raw_body = response.content
        try:
            payload = json.loads(raw_body)
            if not isinstance(payload, Mapping):
                raise ValueError("response JSON must be an object")
            transcript = normalize_elevenlabs_transcript(
                payload,
                request,
                requested_model=self.model,
            )
        except (json.JSONDecodeError, TypeError, ValueError) as exc:
            raise ASRProviderError(
                "ElevenLabs accepted the request but returned an invalid transcript response",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=ASRRequestOutcome.ACCEPTED,
            ) from exc
        return ASRProviderResponse(
            transcript=transcript,
            raw_body=raw_body,
            media_type=response.headers.get("Content-Type", "application/json"),
        )
