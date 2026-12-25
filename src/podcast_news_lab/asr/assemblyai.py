from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Callable, Mapping
from contextlib import nullcontext
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any

import httpx

from podcast_news_lab.asr.assemblyai_checkpoint import AssemblyAICheckpoint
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
    build_asr_job_identity,
)
from podcast_news_lab.asr.transport_audio import (
    UploadProgressReader,
    safe_transport_error_message,
)

ASSEMBLYAI_BASE_URL = "https://api.assemblyai.com/v2"
ASSEMBLYAI_MODEL = "universal-3-5-pro"
_CONNECT_TIMEOUT_SECONDS = 15.0
_WRITE_TIMEOUT_SECONDS = 15 * 60.0
_READ_TIMEOUT_SECONDS = 30 * 60.0
# A completed transcript (every word with timings) can take minutes to cross a slow
# international link, and a pool gateway sends nothing until it holds the whole body.
_POLL_TIMEOUT = httpx.Timeout(connect=15.0, read=300.0, write=30.0, pool=60.0)
_POOL_TIMEOUT_SECONDS = 15.0


def _milliseconds(value: Any) -> float | None:
    if value is None:
        return None
    return float(value) / 1000


def _normalize_words(raw_words: Any) -> list[CanonicalWord]:
    if raw_words is None:
        return []
    if not isinstance(raw_words, list):
        raise ValueError("AssemblyAI words must be a list")
    words: list[CanonicalWord] = []
    for item in raw_words:
        if not isinstance(item, Mapping):
            raise ValueError("AssemblyAI word entries must be objects")
        text = str(item.get("text") or "")
        if not text:
            continue
        words.append(
            CanonicalWord(
                text=text,
                start_seconds=_milliseconds(item.get("start")),
                end_seconds=_milliseconds(item.get("end")),
                speaker=item.get("speaker"),
                confidence=None if item.get("confidence") is None else float(item["confidence"]),
            )
        )
    return words


def _normalize_utterances(raw_utterances: Any) -> list[CanonicalSegment]:
    if raw_utterances is None:
        return []
    if not isinstance(raw_utterances, list):
        raise ValueError("AssemblyAI utterances must be a list")
    segments: list[CanonicalSegment] = []
    for item in raw_utterances:
        if not isinstance(item, Mapping):
            raise ValueError("AssemblyAI utterance entries must be objects")
        text = str(item.get("text") or "")
        if not text.strip():
            continue
        start = _milliseconds(item.get("start"))
        end = _milliseconds(item.get("end"))
        if start is None or end is None:
            raise ValueError("AssemblyAI utterances require start and end timestamps")
        segments.append(
            CanonicalSegment(
                start_seconds=start,
                end_seconds=end,
                text=text,
                speaker=item.get("speaker"),
                confidence=None if item.get("confidence") is None else float(item["confidence"]),
            )
        )
    return segments


def _segments_from_words(words: list[CanonicalWord]) -> list[CanonicalSegment]:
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
            if start is not None and end is not None and end >= start:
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
        if current and word.speaker != current_speaker:
            flush()
        if not current:
            current_speaker = word.speaker
        current.append(word)
    flush()
    return segments


def normalize_assemblyai_transcript(
    raw: Mapping[str, Any],
    request: ASRTranscriptionRequest,
    *,
    requested_model: str = ASSEMBLYAI_MODEL,
) -> CanonicalTranscript:
    """Normalize one completed AssemblyAI transcript without changing its text."""

    actual_model = str(raw.get("speech_model_used") or requested_model)
    words = _normalize_words(raw.get("words"))
    segments = _normalize_utterances(raw.get("utterances")) or _segments_from_words(words)
    text = str(raw.get("text") or "")
    if not text.strip():
        text = "".join(word.text for word in words)
    has_speaker = any(word.speaker for word in words) or any(
        segment.speaker for segment in segments
    )
    return CanonicalTranscript(
        provider=ASRProviderKind.ASSEMBLYAI.value,
        model=actual_model,
        request_id=raw.get("id"),
        audio_sha256=request.audio_sha256,
        audio_duration_seconds=request.audio_duration_seconds,
        language=raw.get("language_code"),
        text=text,
        segments=segments,
        words=words,
        capabilities=ASRCapabilities(
            speaker_diarization=has_speaker,
            word_timestamps=any(word.start_seconds is not None for word in words),
            segment_timestamps=bool(segments),
        ),
        timestamp_origin="provider_utterance",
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


def _status_error(
    response: httpx.Response,
    *,
    accepted: bool = False,
    upload: UploadProgressReader | None = None,
) -> ASRProviderError:
    status = response.status_code
    if status in {401, 403}:
        category = ASRErrorCategory.AUTHENTICATION
    elif status == 429:
        category = ASRErrorCategory.RATE_LIMITED
    elif status in {400, 404, 413, 415, 422}:
        category = ASRErrorCategory.INVALID_REQUEST
    elif status >= 500 or status in {408, 425}:
        category = ASRErrorCategory.PROVIDER_FAILURE
    else:
        category = ASRErrorCategory.UNKNOWN
    if accepted:
        outcome = ASRRequestOutcome.ACCEPTED
    elif 400 <= status < 500:
        outcome = ASRRequestOutcome.REJECTED
    else:
        outcome = ASRRequestOutcome.UNKNOWN
    return ASRProviderError(
        f"AssemblyAI speech-to-text returned HTTP {status}",
        category=category,
        request_outcome=outcome,
        retry_after_seconds=_retry_after_seconds(response.headers.get("Retry-After")),
        upload_bytes_read=upload.bytes_read if upload else None,
        upload_bytes_total=upload.bytes_total if upload else None,
    )


class AssemblyAIASRAdapter:
    """One paid submission; resumable checkpoints and bounded read-only polling."""

    provider = ASRProviderKind.ASSEMBLYAI.value
    capabilities = ASRCapabilities(
        speaker_diarization=True,
        word_timestamps=True,
        segment_timestamps=True,
    )

    def __init__(
        self,
        api_key: str,
        *,
        model: str = ASSEMBLYAI_MODEL,
        base_url: str = ASSEMBLYAI_BASE_URL,
        timeout_seconds: float = _READ_TIMEOUT_SECONDS,
        poll_timeout_seconds: float = 600.0,
        poll_interval_seconds: float = 3.0,
        transport: httpx.BaseTransport | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        checkpoint_dir: Path | None = None,
    ) -> None:
        if not api_key.strip():
            raise ValueError("AssemblyAI API key must not be empty")
        if not model.strip():
            raise ValueError("AssemblyAI model must not be empty")
        if poll_timeout_seconds <= 0 or poll_interval_seconds < 0:
            raise ValueError("AssemblyAI polling limits must be positive")
        self.model = model.strip()
        normalized_base = base_url.rstrip("/")
        self._upload_endpoint = f"{normalized_base}/upload"
        self._transcript_endpoint = f"{normalized_base}/transcript"
        self._api_key = api_key
        self._poll_timeout_seconds = poll_timeout_seconds
        self._poll_interval_seconds = poll_interval_seconds
        self._monotonic = monotonic
        self._sleep = sleep
        self._checkpoint_dir = checkpoint_dir
        self.network_request_performed = False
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

    def __enter__(self) -> AssemblyAIASRAdapter:
        return self

    def __exit__(self, exc_type: object, exc_value: object, traceback: object) -> None:
        self.close()

    @property
    def identity_options(self) -> Mapping[str, str | bool]:
        return {
            "input_method": "source_url_or_provider_upload",
            "file_upload": True,
            "supports_source_url": True,
            "language_detection": True,
            "speaker_labels": True,
        }

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        return self.transcribe_with_response(request).transcript

    def _transport_error(
        self,
        exc: httpx.RequestError,
        *,
        stage: str,
        accepted: bool,
        upload: UploadProgressReader | None = None,
    ) -> ASRProviderError:
        if accepted:
            outcome = ASRRequestOutcome.ACCEPTED
        elif isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)) and stage == "upload":
            outcome = ASRRequestOutcome.NOT_SUBMITTED
        else:
            outcome = ASRRequestOutcome.UNKNOWN
        category = (
            ASRErrorCategory.TRANSIENT
            if isinstance(
                exc,
                (
                    httpx.ConnectError,
                    httpx.ConnectTimeout,
                    httpx.ReadError,
                    httpx.ReadTimeout,
                    httpx.RemoteProtocolError,
                    httpx.WriteError,
                    httpx.WriteTimeout,
                ),
            )
            else ASRErrorCategory.UNKNOWN
        )
        return ASRProviderError(
            safe_transport_error_message(
                f"AssemblyAI {stage} transport failed without retry",
                exc,
                secrets=(self._api_key,),
                upload=upload,
            ),
            category=category,
            request_outcome=outcome,
            upload_bytes_read=upload.bytes_read if upload else None,
            upload_bytes_total=upload.bytes_total if upload else None,
        )

    @staticmethod
    def _json_object(response: httpx.Response, *, accepted: bool) -> Mapping[str, Any]:
        try:
            payload = json.loads(response.content)
        except json.JSONDecodeError as exc:
            raise ASRProviderError(
                "AssemblyAI returned an invalid JSON response",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=(
                    ASRRequestOutcome.ACCEPTED if accepted else ASRRequestOutcome.UNKNOWN
                ),
            ) from exc
        if not isinstance(payload, Mapping):
            raise ASRProviderError(
                "AssemblyAI returned an unexpected JSON response",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=(
                    ASRRequestOutcome.ACCEPTED if accepted else ASRRequestOutcome.UNKNOWN
                ),
            )
        return payload

    def _submit(
        self, request: ASRTranscriptionRequest, checkpoint: AssemblyAICheckpoint | None
    ) -> httpx.Response:
        # Official HTTP flow and response contract:
        # https://www.assemblyai.com/docs/pre-recorded-audio/getting-started/transcribe-an-audio-file#using-the-http-api-directly
        self.network_request_performed = True
        headers = {"authorization": self._api_key}
        upload: UploadProgressReader | None = None
        audio_url = request.source_url
        if audio_url is None:
            try:
                with request.audio_path.open("rb") as audio:
                    upload = UploadProgressReader(audio, request.audio_path)
                    upload_response = self._client.post(
                        self._upload_endpoint,
                        headers={**headers, "Content-Type": "application/octet-stream"},
                        content=upload,
                    )
            except httpx.RequestError as exc:
                raise self._transport_error(
                    exc,
                    stage="upload",
                    accepted=False,
                    upload=upload,
                ) from exc
            if not upload_response.is_success:
                raise _status_error(upload_response, upload=upload)
            upload_payload = self._json_object(upload_response, accepted=False)
            audio_url = upload_payload.get("upload_url")
            if not isinstance(audio_url, str) or not audio_url.startswith("https://"):
                raise ASRProviderError(
                    "AssemblyAI accepted the upload without returning an HTTPS audio URL",
                    category=ASRErrorCategory.PROVIDER_FAILURE,
                    request_outcome=ASRRequestOutcome.UNKNOWN,
                )

        if checkpoint:
            # Crash/transport uncertainty after POST must never trigger another
            # paid submission. Only a saved accepted ID permits automatic resume.
            checkpoint.write({"state": "submitting"})
        try:
            submit_response = self._client.post(
                self._transcript_endpoint,
                headers={**headers, "Content-Type": "application/json"},
                json={
                    "audio_url": audio_url,
                    "speech_models": [self.model],
                    "language_detection": True,
                    "speaker_labels": True,
                },
            )
        except httpx.RequestError as exc:
            raise self._transport_error(exc, stage="submit", accepted=False) from exc
        if not submit_response.is_success:
            if checkpoint and submit_response.status_code in {
                400,
                401,
                403,
                404,
                413,
                415,
                422,
                429,
            }:
                checkpoint.write({"state": "rejected", "http_status": submit_response.status_code})
            raise _status_error(submit_response)
        return submit_response

    def checkpoint_for(self, request: ASRTranscriptionRequest) -> AssemblyAICheckpoint | None:
        if self._checkpoint_dir is None:
            return None
        identity = build_asr_job_identity(
            request,
            provider=self.provider,
            model=self.model,
            provider_options={
                **self.identity_options,
                "endpoint_sha256": hashlib.sha256(self._transcript_endpoint.encode()).hexdigest(),
            },
        )
        return AssemblyAICheckpoint(self._checkpoint_dir, identity.job_id)

    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse:
        self.network_request_performed = False
        checkpoint = self.checkpoint_for(request)
        with checkpoint.lock() if checkpoint else nullcontext():
            return self._transcribe_resumable(request, checkpoint)

    def _transcribe_resumable(
        self,
        request: ASRTranscriptionRequest,
        checkpoint: AssemblyAICheckpoint | None,
    ) -> ASRProviderResponse:
        saved = checkpoint.read() if checkpoint else None
        if saved and saved["state"] == "rejected":
            saved = None  # A subsequent explicit attempt may retry a definite rejection.
        if saved and saved["state"] == "submitting":
            raise ASRProviderError(
                "AssemblyAI submission outcome is unknown; check the existing task before retrying",
                category=ASRErrorCategory.UNKNOWN,
                request_outcome=ASRRequestOutcome.UNKNOWN,
            )
        if saved:
            submit_response = httpx.Response(200, content=saved["body"].encode("utf-8"))
        else:
            submit_response = self._submit(request, checkpoint)
        submitted = self._json_object(submit_response, accepted=False)
        transcript_id = submitted.get("id")
        if not isinstance(transcript_id, str) or not transcript_id.strip():
            raise ASRProviderError(
                "AssemblyAI accepted the request without returning a transcript ID",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=ASRRequestOutcome.UNKNOWN,
            )
        if checkpoint:
            checkpoint.write({"state": "accepted", "body": submit_response.content.decode("utf-8")})

        deadline = self._monotonic() + self._poll_timeout_seconds
        final_response = submit_response
        payload = submitted
        poll_failures = 0
        while str(payload.get("status") or "").lower() not in {"completed", "error"}:
            if self._monotonic() >= deadline:
                raise ASRProviderError(
                    "AssemblyAI polling timed out after the transcript was accepted",
                    category=ASRErrorCategory.TRANSIENT,
                    request_outcome=ASRRequestOutcome.ACCEPTED,
                )
            self._sleep(self._poll_interval_seconds)
            try:
                self.network_request_performed = True
                final_response = self._client.get(
                    f"{self._transcript_endpoint}/{transcript_id}",
                    headers={"authorization": self._api_key},
                    timeout=_POLL_TIMEOUT,
                )
            except httpx.RequestError as exc:
                poll_failures += 1
                if poll_failures <= 3 and self._monotonic() < deadline:
                    self._sleep(min(2**poll_failures, 10))
                    continue
                raise self._transport_error(exc, stage="poll", accepted=True) from exc
            if not final_response.is_success:
                poll_failures += 1
                if (
                    final_response.status_code in {408, 425, 429, 500, 502, 503, 504}
                    and poll_failures <= 3
                    and self._monotonic() < deadline
                ):
                    delay = _retry_after_seconds(final_response.headers.get("Retry-After"))
                    self._sleep(
                        min(
                            delay if delay is not None else 2**poll_failures,
                            30,
                            max(0, deadline - self._monotonic()),
                        )
                    )
                    continue
                raise _status_error(final_response, accepted=True)
            payload = self._json_object(final_response, accepted=True)
            poll_failures = 0
            if checkpoint:
                checkpoint.write(
                    {"state": "accepted", "body": final_response.content.decode("utf-8")}
                )

        if str(payload.get("status")).lower() != "completed":
            raise ASRProviderError(
                "AssemblyAI accepted the request but transcription failed",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=ASRRequestOutcome.ACCEPTED,
            )
        actual_model = payload.get("speech_model_used")
        if actual_model is not None and str(actual_model) != self.model:
            raise ASRProviderError(
                "AssemblyAI completed with a different speech model than requested",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=ASRRequestOutcome.ACCEPTED,
            )
        try:
            transcript = normalize_assemblyai_transcript(
                payload,
                request,
                requested_model=self.model,
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise ASRProviderError(
                "AssemblyAI accepted the request but returned an invalid transcript response",
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=ASRRequestOutcome.ACCEPTED,
            ) from exc
        return ASRProviderResponse(
            transcript=transcript,
            raw_body=final_response.content,
            media_type=final_response.headers.get("Content-Type", "application/json"),
        )
