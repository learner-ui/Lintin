from __future__ import annotations

from abc import ABC, abstractmethod
from pathlib import Path

from podcast_news_lab.schemas import TranscriptResult


class ASRBackend(ABC):
    name: str
    model: str

    @abstractmethod
    def transcribe(
        self,
        audio_path: Path,
        language: str,
        initial_prompt: str | None = None,
    ) -> TranscriptResult:
        """Transcribe one decodable audio file."""
