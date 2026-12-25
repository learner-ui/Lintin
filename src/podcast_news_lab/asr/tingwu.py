from __future__ import annotations

import json
import time
import uuid
from collections.abc import Callable, Mapping

import httpx

from podcast_news_lab.asr import tingwu_transcript as _transcript
from podcast_news_lab.asr import tingwu_transport as _transport
from podcast_news_lab.asr.contracts import (
    ASRCapabilities,
    ASRErrorCategory,
    ASRProviderError,
    ASRProviderKind,
    ASRProviderResponse,
    ASRRequestOutcome,
    ASRTranscriptionRequest,
    CanonicalTranscript,
)
from podcast_news_lab.asr.tingwu_transport import (
    TINGWU_MODEL,
    AlibabaOssAudioStager,
    AlibabaTingwuTaskClient,
    TingwuAudioStager,
    TingwuStagingError,
    TingwuTaskClient,
)

# Keep the historical constants and injected transport types available from
# ``asr.tingwu`` while their implementation lives in the transport boundary.
TINGWU_BASE_URL = _transport.TINGWU_BASE_URL
TINGWU_ENDPOINT = _transport.TINGWU_ENDPOINT
TINGWU_OSS_ENDPOINT = _transport.TINGWU_OSS_ENDPOINT
TINGWU_REGION = _transport.TINGWU_REGION

# Preserve every historical ``asr.tingwu`` import while the pure result
# boundary is owned by ``asr.tingwu_transcript``.
_code_category = _transcript._code_category
_confidence = _transcript._confidence
_milliseconds = _transcript._milliseconds
_safe_raw_body = _transcript._safe_raw_body
_source_language = _transcript._source_language
_timestamp_pair = _transcript._timestamp_pair
normalize_tingwu_transcript = _transcript.normalize_tingwu_transcript


class TingwuASRAdapter:
    """One CreateTask, same-task polling, private OSS cleanup, and no resubmission."""

    provider = ASRProviderKind.TINGWU.value
    capabilities = ASRCapabilities(
        speaker_diarization=True,
        word_timestamps=True,
        segment_timestamps=True,
    )

    def __init__(
        self,
        access_key_id: str,
        access_key_secret: str,
        app_key: str,
        oss_bucket: str,
        *,
        model: str = TINGWU_MODEL,
        poll_timeout_seconds: float = 1800,
        poll_interval_seconds: float = 3,
        task_client: TingwuTaskClient | None = None,
        stager: TingwuAudioStager | None = None,
        result_transport: httpx.BaseTransport | None = None,
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        required_values = (access_key_id, access_key_secret, app_key, oss_bucket, model)
        if not all(value.strip() for value in required_values):
            raise ValueError("Tingwu credentials, OSS bucket, and model must not be empty")
        if poll_timeout_seconds <= 0 or poll_interval_seconds < 0:
            raise ValueError("Tingwu polling limits must be positive")
        self.model = model.strip()
        self._app_key = app_key
        self._task_client = task_client or AlibabaTingwuTaskClient(
            access_key_id,
            access_key_secret,
        )
        self._stager = stager or AlibabaOssAudioStager(
            access_key_id,
            access_key_secret,
            oss_bucket,
        )
        # A Tingwu task downloads exactly one result document after polling.
        # Keep the injected transport, but scope the HTTPX client to that one
        # download so every socket pool is explicitly closed even when parsing
        # or status handling raises.
        self._result_transport = result_transport
        self._poll_timeout_seconds = poll_timeout_seconds
        self._poll_interval_seconds = poll_interval_seconds
        self._monotonic = monotonic
        self._sleep = sleep

    @property
    def identity_options(self) -> Mapping[str, str | bool | int]:
        return {
            "api_version": "2023-09-30",
            "task_type": "offline",
            "input_method": "private_oss_temporary_signed_url",
            "progressive_callbacks": False,
            "diarization": True,
            "speaker_count": 0,
            "audio_event_detection": False,
            "translation": False,
            "summarization": False,
            "text_polish": False,
        }

    def transcribe(self, request: ASRTranscriptionRequest) -> CanonicalTranscript:
        return self.transcribe_with_response(request).transcript

    def transcribe_with_response(self, request: ASRTranscriptionRequest) -> ASRProviderResponse:
        # CreateTask accepts an HTTP(S) FileUrl and returns TaskId; GetTaskInfo is the
        # only operation used after acceptance. No CreateTask retry is configured.
        # https://help.aliyun.com/zh/tingwu/api-tingwu-2023-09-30-createtask
        # https://help.aliyun.com/zh/tingwu/api-tingwu-2023-09-30-gettaskinfo
        accepted = False
        try:
            with self._stager.stage(request.audio_path, request.audio_sha256) as signed_url:
                try:
                    submitted = self._task_client.create_task(
                        file_url=signed_url,
                        app_key=self._app_key,
                        source_language=_source_language(request.language),
                        task_key=f"pnlab-{uuid.uuid4().hex}",
                    )
                except Exception as exc:
                    raise ASRProviderError(
                        "Tingwu CreateTask failed with an unknown submission outcome",
                        category=ASRErrorCategory.TRANSIENT,
                        request_outcome=ASRRequestOutcome.UNKNOWN,
                    ) from exc
                if str(submitted.get("Code")) != "0":
                    raise ASRProviderError(
                        "Tingwu CreateTask was rejected",
                        category=_code_category(submitted),
                        request_outcome=ASRRequestOutcome.REJECTED,
                    )
                data = submitted.get("Data")
                task_id = data.get("TaskId") if isinstance(data, Mapping) else None
                if not isinstance(task_id, str) or not task_id.strip():
                    raise ASRProviderError(
                        "Tingwu CreateTask returned success without a TaskId",
                        category=ASRErrorCategory.PROVIDER_FAILURE,
                        request_outcome=ASRRequestOutcome.UNKNOWN,
                    )
                accepted = True

                deadline = self._monotonic() + self._poll_timeout_seconds
                while True:
                    if self._monotonic() >= deadline:
                        raise ASRProviderError(
                            "Tingwu polling timed out after CreateTask was accepted",
                            category=ASRErrorCategory.TRANSIENT,
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        )
                    self._sleep(self._poll_interval_seconds)
                    try:
                        task_info = self._task_client.get_task_info(task_id)
                    except Exception as exc:
                        raise ASRProviderError(
                            "Tingwu GetTaskInfo failed after CreateTask was accepted",
                            category=ASRErrorCategory.TRANSIENT,
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        ) from exc
                    if str(task_info.get("Code")) != "0":
                        raise ASRProviderError(
                            "Tingwu GetTaskInfo failed after CreateTask was accepted",
                            category=_code_category(task_info),
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        )
                    info_data = task_info.get("Data")
                    if not isinstance(info_data, Mapping):
                        raise ASRProviderError(
                            "Tingwu GetTaskInfo returned an invalid response",
                            category=ASRErrorCategory.PROVIDER_FAILURE,
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        )
                    status = str(info_data.get("TaskStatus") or "").upper()
                    if status in {"FAILED", "INVALID", "ERROR"}:
                        raise ASRProviderError(
                            "Tingwu accepted the task but transcription failed",
                            category=_code_category(info_data),
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        )
                    if status not in {"COMPLETED", "SUCCESS", "SUCCEEDED"}:
                        continue
                    result = info_data.get("Result")
                    transcription_url = (
                        result.get("Transcription") if isinstance(result, Mapping) else None
                    )
                    if not isinstance(transcription_url, str) or not transcription_url.startswith(
                        "https://"
                    ):
                        raise ASRProviderError(
                            "Tingwu completed without a secure transcription result URL",
                            category=ASRErrorCategory.PROVIDER_FAILURE,
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        )
                    try:
                        with httpx.Client(
                            timeout=httpx.Timeout(60, connect=15),
                            transport=self._result_transport,
                            follow_redirects=False,
                        ) as result_client:
                            response = result_client.get(transcription_url)
                    except httpx.RequestError as exc:
                        raise ASRProviderError(
                            "Tingwu result download failed after CreateTask was accepted",
                            category=ASRErrorCategory.TRANSIENT,
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        ) from exc
                    if not response.is_success:
                        raise ASRProviderError(
                            f"Tingwu result download returned HTTP {response.status_code}",
                            category=(
                                ASRErrorCategory.TRANSIENT
                                if response.status_code >= 500
                                else ASRErrorCategory.PROVIDER_FAILURE
                            ),
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        )
                    try:
                        raw = json.loads(response.content)
                        if not isinstance(raw, Mapping):
                            raise ValueError("result must be an object")
                        transcript = normalize_tingwu_transcript(
                            raw,
                            request,
                            task_id=task_id,
                            requested_model=self.model,
                        )
                    except (json.JSONDecodeError, TypeError, ValueError) as exc:
                        raise ASRProviderError(
                            "Tingwu accepted the task but returned an invalid transcript result",
                            category=ASRErrorCategory.PROVIDER_FAILURE,
                            request_outcome=ASRRequestOutcome.ACCEPTED,
                        ) from exc
                    return ASRProviderResponse(
                        transcript=transcript,
                        raw_body=_safe_raw_body(raw),
                        media_type="application/json",
                    )
        except TingwuStagingError as exc:
            raise ASRProviderError(
                str(exc),
                category=ASRErrorCategory.PROVIDER_FAILURE,
                request_outcome=(
                    ASRRequestOutcome.ACCEPTED
                    if accepted
                    else (
                        ASRRequestOutcome.UNKNOWN
                        if exc.upload_attempted
                        else ASRRequestOutcome.NOT_SUBMITTED
                    )
                ),
            ) from exc
