"""Alibaba SDK and private OSS transport boundaries for Tingwu."""

from __future__ import annotations

import uuid
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Protocol

TINGWU_ENDPOINT = "tingwu.cn-beijing.aliyuncs.com"
TINGWU_BASE_URL = f"https://{TINGWU_ENDPOINT}"
TINGWU_REGION = "cn-beijing"
TINGWU_MODEL = "tingwu-offline-2023-09-30"
TINGWU_OSS_ENDPOINT = "https://oss-cn-beijing.aliyuncs.com"


class TingwuTaskClient(Protocol):
    """The small task API surface used by the adapter orchestration."""

    def create_task(
        self,
        *,
        file_url: str,
        app_key: str,
        source_language: str,
        task_key: str,
    ) -> Mapping[str, Any]: ...

    def get_task_info(self, task_id: str) -> Mapping[str, Any]: ...


class TingwuAudioStager(Protocol):
    """Private object staging contract injected into the adapter."""

    def stage(self, audio_path: Path, audio_sha256: str) -> Iterator[str]: ...


class TingwuStagingError(RuntimeError):
    """A sanitized staging failure with explicit upload-attempt evidence."""

    def __init__(self, message: str, *, upload_attempted: bool) -> None:
        super().__init__(message)
        self.upload_attempted = upload_attempted


class AlibabaTingwuTaskClient:
    """Official Alibaba Cloud SDK wrapper with SDK retries explicitly disabled."""

    def __init__(self, access_key_id: str, access_key_secret: str) -> None:
        # Official Tingwu API/SDK references:
        # https://help.aliyun.com/zh/tingwu/install-the-sdk
        # https://help.aliyun.com/zh/tingwu/api-tingwu-2023-09-30-createtask
        try:
            from alibabacloud_tea_openapi import models as openapi_models
            from alibabacloud_tea_util import models as util_models
            from alibabacloud_tingwu20230930.client import Client
        except ImportError as exc:  # pragma: no cover - environment-specific dependency guard
            raise RuntimeError(
                "Tingwu requires the official Alibaba Cloud Tingwu SDK dependency"
            ) from exc

        config = openapi_models.Config(
            access_key_id=access_key_id,
            access_key_secret=access_key_secret,
            region_id=TINGWU_REGION,
            endpoint=TINGWU_ENDPOINT,
        )
        self._client = Client(config)
        self._runtime = util_models.RuntimeOptions(
            autoretry=False,
            max_attempts=1,
            connect_timeout=10_000,
            read_timeout=60_000,
        )

    def create_task(
        self,
        *,
        file_url: str,
        app_key: str,
        source_language: str,
        task_key: str,
    ) -> Mapping[str, Any]:
        from alibabacloud_tingwu20230930 import models

        request = models.CreateTaskRequest(
            app_key=app_key,
            type="offline",
            input=models.CreateTaskRequestInput(
                file_url=file_url,
                source_language=source_language,
                progressive_callbacks_enabled=False,
                task_key=task_key,
            ),
            parameters=models.CreateTaskRequestParameters(
                transcription=models.CreateTaskRequestParametersTranscription(
                    audio_event_detection_enabled=False,
                    diarization_enabled=True,
                    diarization=(
                        models.CreateTaskRequestParametersTranscriptionDiarization(speaker_count=0)
                    ),
                ),
                translation_enabled=False,
                summarization_enabled=False,
                auto_chapters_enabled=False,
                meeting_assistance_enabled=False,
                text_polish_enabled=False,
                custom_prompt_enabled=False,
                content_extraction_enabled=False,
                identity_recognition_enabled=False,
                ppt_extraction_enabled=False,
                service_inspection_enabled=False,
            ),
        )
        response = self._client.create_task_with_options(request, {}, self._runtime)
        return response.body.to_map()

    def get_task_info(self, task_id: str) -> Mapping[str, Any]:
        response = self._client.get_task_info_with_options(task_id, {}, self._runtime)
        return response.body.to_map()


class AlibabaOssAudioStager:
    """Private Beijing OSS staging whose signed URL never leaves this context."""

    def __init__(
        self,
        access_key_id: str,
        access_key_secret: str,
        bucket_name: str,
        *,
        signed_url_ttl_seconds: int = 3600,
    ) -> None:
        if not bucket_name.strip():
            raise ValueError("Tingwu requires a private Beijing OSS bucket")
        try:
            import oss2
        except ImportError as exc:  # pragma: no cover - environment-specific dependency guard
            raise RuntimeError("Tingwu requires the official Alibaba OSS SDK dependency") from exc
        auth = oss2.Auth(access_key_id, access_key_secret)
        self._bucket = oss2.Bucket(auth, TINGWU_OSS_ENDPOINT, bucket_name.strip())
        self._signed_url_ttl_seconds = signed_url_ttl_seconds

    @contextmanager
    def stage(self, audio_path: Path, audio_sha256: str) -> Iterator[str]:
        # Official private-object signed URL and deletion references:
        # https://help.aliyun.com/zh/oss/developer-reference/python-download-using-a-presigned-url
        # https://help.aliyun.com/zh/oss/developer-reference/delete-objects-2
        upload_attempted = False
        suffix = audio_path.suffix.lower() or ".audio"
        object_key = f"podcast-news-lab/tingwu/{uuid.uuid4().hex}/{audio_sha256}{suffix}"
        try:
            acl = str(self._bucket.get_bucket_acl().acl).lower()
            if "private" not in acl:
                raise TingwuStagingError(
                    "Tingwu OSS staging bucket must be private",
                    upload_attempted=False,
                )
            upload_attempted = True
            result = self._bucket.put_object_from_file(object_key, str(audio_path))
            if int(getattr(result, "status", 0)) not in {200, 201}:
                raise TingwuStagingError(
                    "Tingwu OSS staging upload failed",
                    upload_attempted=True,
                )
            metadata = self._bucket.get_object_meta(object_key)
            if int(getattr(metadata, "content_length", -1)) != audio_path.stat().st_size:
                raise TingwuStagingError(
                    "Tingwu OSS staged object size did not match the source audio",
                    upload_attempted=True,
                )
            signed_url = self._bucket.sign_url(
                "GET",
                object_key,
                self._signed_url_ttl_seconds,
                slash_safe=True,
            )
            if not isinstance(signed_url, str) or not signed_url.startswith("https://"):
                raise TingwuStagingError(
                    "Tingwu OSS did not return a secure signed URL",
                    upload_attempted=True,
                )
            yield signed_url
        except TingwuStagingError:
            raise
        except Exception as exc:
            raise TingwuStagingError(
                "Tingwu OSS staging failed without exposing provider details",
                upload_attempted=upload_attempted,
            ) from exc
        finally:
            if upload_attempted:
                try:
                    self._bucket.delete_object(object_key)
                    if self._bucket.object_exists(object_key):
                        raise RuntimeError("staged object still exists")
                except Exception as exc:
                    raise TingwuStagingError(
                        "Tingwu OSS staging cleanup failed",
                        upload_attempted=True,
                    ) from exc


__all__ = [
    "TINGWU_BASE_URL",
    "TINGWU_ENDPOINT",
    "TINGWU_MODEL",
    "TINGWU_OSS_ENDPOINT",
    "TINGWU_REGION",
    "AlibabaOssAudioStager",
    "AlibabaTingwuTaskClient",
    "TingwuAudioStager",
    "TingwuStagingError",
    "TingwuTaskClient",
]
