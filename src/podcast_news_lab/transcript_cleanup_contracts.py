"""Validated DTOs exchanged by the faithful transcript cleanup workflow."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator


class TranscriptCleanupChange(BaseModel):
    source: str = Field(min_length=1, max_length=2000)
    target: str = Field(min_length=1, max_length=2000)
    type: Literal["entity", "homophone", "numeric_format", "punctuation", "token_merge"]
    confidence: float = Field(ge=0, le=1)
    evidence: Literal[
        "episode_context",
        "verified_context",
        "glossary",
        "deterministic_rule",
        "web_verified",
        "uncertain",
    ]
    evidence_urls: list[str] = Field(default_factory=list, max_length=4)
    evidence_titles: list[str] = Field(default_factory=list, max_length=4)

    @field_validator("type", "evidence", mode="before")
    @classmethod
    def strip_enum_whitespace(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class TranscriptEntityCandidate(BaseModel):
    segment_id: str = Field(min_length=1, max_length=80)
    source_text: str = Field(min_length=1, max_length=160)
    candidate_text: str = Field(min_length=1, max_length=160)
    context_hint: str = Field(default="", max_length=240)
    confidence: float = Field(ge=0, le=1)


class TranscriptCleanupSegment(BaseModel):
    segment_id: str = Field(min_length=1, max_length=80)
    corrected_text: str = Field(min_length=1, max_length=12_000)
    decision: Literal["changed", "unchanged"]
    changes: list[TranscriptCleanupChange] = Field(default_factory=list, max_length=64)

    @field_validator("decision", mode="before")
    @classmethod
    def strip_decision_whitespace(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("corrected_text")
    @classmethod
    def strip_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("corrected_text must not be empty")
        return value


class TranscriptCleanupOutput(BaseModel):
    segments: list[TranscriptCleanupSegment] = Field(min_length=1, max_length=5000)
    entity_candidates: list[TranscriptEntityCandidate] = Field(
        default_factory=list,
        max_length=48,
    )


__all__ = [
    "TranscriptCleanupChange",
    "TranscriptCleanupOutput",
    "TranscriptCleanupSegment",
    "TranscriptEntityCandidate",
]
