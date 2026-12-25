from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit

from podcast_news_lab.asr.contracts import ASRProviderKind


@dataclass(frozen=True)
class ASRProviderDefinition:
    adapter_status: str
    capabilities: frozenset[str]
    default_base_url: str
    default_model: str
    requires_credentials: bool = True


PROVIDER_DEFINITIONS = {
    ASRProviderKind.ELEVENLABS: ASRProviderDefinition(
        adapter_status="available",
        capabilities=frozenset(
            {
                "transcription",
                "word_timestamps",
                "segment_timestamps",
                "speaker_diarization",
            }
        ),
        default_base_url="https://api.elevenlabs.io/v1",
        default_model="scribe_v2",
    ),
    ASRProviderKind.DEEPINFRA: ASRProviderDefinition(
        adapter_status="available",
        capabilities=frozenset({"transcription", "word_timestamps", "segment_timestamps"}),
        default_base_url="https://api.deepinfra.com/v1/inference",
        default_model="Qwen/Qwen3-ASR-1.7B",
    ),
    ASRProviderKind.ASSEMBLYAI: ASRProviderDefinition(
        adapter_status="available",
        capabilities=frozenset(
            {
                "transcription",
                "word_timestamps",
                "segment_timestamps",
                "speaker_diarization",
            }
        ),
        default_base_url="https://api.assemblyai.com/v2",
        default_model="universal-3-5-pro",
    ),
    ASRProviderKind.TINGWU: ASRProviderDefinition(
        adapter_status="available",
        capabilities=frozenset(
            {
                "transcription",
                "word_timestamps",
                "segment_timestamps",
                "speaker_diarization",
            }
        ),
        default_base_url="https://tingwu.cn-beijing.aliyuncs.com",
        default_model="tingwu-offline-2023-09-30",
    ),
    ASRProviderKind.LOCAL: ASRProviderDefinition(
        adapter_status="available",
        capabilities=frozenset({"transcription", "segment_timestamps"}),
        default_base_url="",
        default_model="mlx-community/whisper-large-v3-turbo",
        requires_credentials=False,
    ),
}


def normalize_asr_base_url(value: str, provider_type: ASRProviderKind) -> str:
    normalized = value.strip().rstrip("/")
    if not normalized and provider_type is ASRProviderKind.LOCAL:
        return ""
    if not normalized:
        raise ValueError("ASR provider URL is required")
    parsed = urlsplit(normalized)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("ASR provider URL must be an absolute http(s) URL")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError(
            "ASR provider URL must not contain credentials, query parameters, or fragments"
        )
    host = (parsed.hostname or "").lower()
    if parsed.scheme == "http" and host not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Non-local ASR providers must use HTTPS")
    resolved = urlunsplit((parsed.scheme, parsed.netloc, parsed.path.rstrip("/"), "", ""))
    if (
        provider_type is ASRProviderKind.TINGWU
        and resolved != PROVIDER_DEFINITIONS[ASRProviderKind.TINGWU].default_base_url
    ):
        raise ValueError("Tingwu uses the fixed official cn-beijing endpoint")
    return resolved
