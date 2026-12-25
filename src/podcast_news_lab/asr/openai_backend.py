from __future__ import annotations

import os
import tempfile
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from openai import OpenAI
from tenacity import retry, stop_after_attempt, wait_exponential_jitter

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.audio.chunking import AudioChunk, make_cloud_chunks
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment


class OpenAITranscriptionBackend(ASRBackend):
    name = "openai"

    def __init__(self, model: str) -> None:
        if not os.getenv("OPENAI_API_KEY"):
            raise RuntimeError("OPENAI_API_KEY is absent")
        self.model = model
        self.client = OpenAI()

    @retry(
        wait=wait_exponential_jitter(initial=1, max=30),
        stop=stop_after_attempt(5),
        reraise=True,
    )
    def _transcribe_chunk(
        self,
        chunk: AudioChunk,
        language: str,
        initial_prompt: str | None = None,
    ) -> str:
        with chunk.path.open("rb") as audio:
            response = self.client.audio.transcriptions.create(
                model=self.model,
                file=audio,
                language=language if language and language != "auto" else None,
                prompt=initial_prompt,
                response_format="json",
            )
        return str(response.text).strip()

    def transcribe(
        self,
        audio_path: Path,
        language: str,
        initial_prompt: str | None = None,
    ) -> TranscriptResult:
        with tempfile.TemporaryDirectory(prefix="pnlab-asr-") as temporary:
            chunks = make_cloud_chunks(audio_path, Path(temporary))
            segments: list[TranscriptSegment] = []
            for chunk in chunks:
                text = self._transcribe_chunk(chunk, language, initial_prompt)
                if text:
                    segments.append(
                        TranscriptSegment(
                            start_seconds=chunk.start_seconds,
                            end_seconds=chunk.end_seconds,
                            text=text,
                        )
                    )
        try:
            package_version = version("openai")
        except PackageNotFoundError:
            package_version = None
        merged = merge_boundary_text([segment.text for segment in segments])
        return TranscriptResult(
            text=merged,
            language=language,
            segments=segments,
            backend=self.name,
            model=self.model,
            timestamp_origin="vad_chunk",
            model_version=package_version,
        )


def merge_boundary_text(parts: list[str]) -> str:
    if not parts:
        return ""
    result = parts[0].strip()
    for part in parts[1:]:
        next_text = part.strip()
        overlap = 0
        maximum = min(80, len(result), len(next_text))
        for size in range(maximum, 3, -1):
            if result[-size:] == next_text[:size]:
                overlap = size
                break
        result = (result + next_text[overlap:]).strip()
    return result
