from __future__ import annotations

from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from typing import Any

from podcast_news_lab.asr.base import ASRBackend
from podcast_news_lab.schemas import TranscriptResult, TranscriptSegment


class MLXWhisperBackend(ASRBackend):
    name = "mlx-whisper"

    def __init__(self, model: str) -> None:
        self.model = model
        try:
            import mlx_whisper
        except ImportError as exc:
            raise RuntimeError(
                "mlx-whisper is not installed; run uv sync --extra local-asr"
            ) from exc
        self._mlx_whisper = mlx_whisper

    def transcribe(
        self,
        audio_path: Path,
        language: str,
        initial_prompt: str | None = None,
    ) -> TranscriptResult:
        kwargs: dict[str, Any] = {
            "path_or_hf_repo": self.model,
            "word_timestamps": True,
            "verbose": False,
        }
        if language and language != "auto":
            kwargs["language"] = language
        if initial_prompt:
            kwargs["initial_prompt"] = initial_prompt
        output = self._mlx_whisper.transcribe(str(audio_path), **kwargs)
        segments: list[TranscriptSegment] = []
        previous_end = 0.0
        for raw in output.get("segments", []):
            text = str(raw.get("text") or "").strip()
            if not text:
                continue
            # Whisper can occasionally emit adjacent segments whose time ranges
            # overlap even though their text remains in decoding order. Keep the
            # text order and clamp only the boundary so one bad range does not
            # invalidate an otherwise usable episode.
            start = max(previous_end, 0.0, float(raw.get("start", 0)))
            end = float(raw.get("end", start))
            if end <= start:
                continue
            segments.append(
                TranscriptSegment(
                    start_seconds=start,
                    end_seconds=end,
                    text=text,
                    confidence=_confidence(raw),
                )
            )
            previous_end = end
        try:
            package_version = version("mlx-whisper")
        except PackageNotFoundError:
            package_version = None
        text = str(output.get("text") or " ".join(segment.text for segment in segments)).strip()
        return TranscriptResult(
            text=text,
            language=output.get("language"),
            segments=segments,
            backend=self.name,
            model=self.model,
            timestamp_origin="model_segment",
            model_version=package_version,
        )


def _confidence(segment: dict[str, Any]) -> float | None:
    avg_logprob = segment.get("avg_logprob")
    if avg_logprob is None:
        return None
    try:
        # Monotonic, bounded indication; not presented as calibrated probability.
        return max(0.0, min(1.0, 1.0 + float(avg_logprob)))
    except (TypeError, ValueError):
        return None
