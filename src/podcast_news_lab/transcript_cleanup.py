"""Backward-compatible exports for the transcript cleanup domain.

New code should import from the owning module:

* ``transcript_cleanup_contracts`` for validated DTOs;
* ``transcript_cleanup_rules`` for pure source-preserving rules; and
* ``transcript_cleanup_validation`` for model-output validation.

This module intentionally contains no implementation so the historical import
path remains stable without becoming another business-logic owner.
"""

from podcast_news_lab.transcript_cleanup_contracts import (
    TranscriptCleanupChange,
    TranscriptCleanupOutput,
    TranscriptCleanupSegment,
    TranscriptEntityCandidate,
)
from podcast_news_lab.transcript_cleanup_rules import (
    apply_contextual_entity_resolutions,
    apply_deterministic_numeric_formatting,
    contextual_entity_resolutions,
    detect_transcript_language,
    normalize_cleanup_candidate,
)
from podcast_news_lab.transcript_cleanup_validation import validate_cleanup_output

__all__ = [
    "TranscriptCleanupChange",
    "TranscriptCleanupOutput",
    "TranscriptCleanupSegment",
    "TranscriptEntityCandidate",
    "apply_contextual_entity_resolutions",
    "apply_deterministic_numeric_formatting",
    "contextual_entity_resolutions",
    "detect_transcript_language",
    "normalize_cleanup_candidate",
    "validate_cleanup_output",
]
