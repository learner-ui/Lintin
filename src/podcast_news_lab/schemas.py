from __future__ import annotations

from datetime import datetime
from pathlib import Path

from pydantic import BaseModel, Field, field_validator, model_validator


class PodcastRecord(BaseModel):
    language: str | None = None
    apple_collection_id: str | None = None
    title: str
    author: str | None = None
    description: str | None = None
    image_url: str | None = None
    feed_url: str
    resolved_at: datetime
    raw_lookup_json: str | None = None


class EpisodeRecord(BaseModel):
    image_url: str | None = None
    guid: str | None = None
    episode_key: str
    title: str
    published_at: datetime
    description: str = ""
    duration_seconds: float | None = None
    enclosure_url: str
    enclosure_type: str | None = None
    enclosure_declared_length: int | None = None
    episode_url: str | None = None
    explicit: str | None = None
    rss_item_hash: str

    @field_validator("episode_key", "title", "enclosure_url", "rss_item_hash")
    @classmethod
    def nonempty(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("must not be empty")
        return value

    @field_validator("published_at")
    @classmethod
    def timezone_required(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("published_at must include timezone")
        return value


class FeedResult(BaseModel):
    podcast: PodcastRecord
    episodes: list[EpisodeRecord]
    requested_count: int
    available_count: int


class AudioProbe(BaseModel):
    path: Path
    duration_seconds: float = Field(gt=0)
    size_bytes: int = Field(gt=0)
    format_name: str | None = None


class TranscriptSegment(BaseModel):
    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(gt=0)
    text: str
    speaker: str | None = None
    confidence: float | None = None

    @model_validator(mode="after")
    def valid_range(self) -> TranscriptSegment:
        if self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds must be greater than start_seconds")
        if not self.text.strip():
            raise ValueError("text must not be empty")
        return self


class TranscriptResult(BaseModel):
    text: str
    language: str | None = None
    segments: list[TranscriptSegment]
    backend: str
    model: str
    timestamp_origin: str
    model_version: str | None = None
    retries: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def monotonic_segments(self) -> TranscriptResult:
        previous = 0.0
        for segment in self.segments:
            if segment.start_seconds + 0.05 < previous:
                raise ValueError("transcript timestamps are not monotonic")
            previous = segment.end_seconds
        if not self.text.strip():
            raise ValueError("transcript text must not be empty")
        return self
