from __future__ import annotations

from typing import Any

try:
    from transcript_readability import (
        ASCII_WORD,
        BODY_MARKER,
        CONTINUATION_ENDINGS,
        CONTINUATION_STARTS,
        HEADLINE_ACTION,
        HEADLINE_BAD_START,
        LONG_SENTENCE_BREAK_MARKERS,
        MARKDOWN_HEADING,
        NEW_SENTENCE_STARTS,
        PROSE_PUNCTUATION,
        SOURCE_OR_DATE_START,
        STRONG_CONTINUATION_STARTS,
        STRUCTURAL_HEADING,
        TERMINAL_PUNCTUATION,
        ParsedTranscript,
        Segment,
        boundary_map,
        clause_boundary,
        content_key,
        content_positions,
        gate,
        is_decimal_or_domain_dot,
        is_heading_candidate,
        load_raw_segments,
        looks_like_question,
        metrics,
        normalize_existing_punctuation,
        normalize_typographic_spacing,
        parse_transcript,
        punctuate_internal_spaces,
        render_body,
        repair_dangling_punctuation,
        segment_terminal,
        shorten_long_sentences,
        slice_segments,
        split_long_paragraph,
        strip_prose_punctuation,
        structural_title_incomplete,
    )
except ModuleNotFoundError:  # support runpy/import from the repository root
    from scripts.transcript_readability import (
        ASCII_WORD,
        BODY_MARKER,
        CONTINUATION_ENDINGS,
        CONTINUATION_STARTS,
        HEADLINE_ACTION,
        HEADLINE_BAD_START,
        LONG_SENTENCE_BREAK_MARKERS,
        MARKDOWN_HEADING,
        NEW_SENTENCE_STARTS,
        PROSE_PUNCTUATION,
        SOURCE_OR_DATE_START,
        STRONG_CONTINUATION_STARTS,
        STRUCTURAL_HEADING,
        TERMINAL_PUNCTUATION,
        ParsedTranscript,
        Segment,
        boundary_map,
        clause_boundary,
        content_key,
        content_positions,
        gate,
        is_decimal_or_domain_dot,
        is_heading_candidate,
        load_raw_segments,
        looks_like_question,
        metrics,
        normalize_existing_punctuation,
        normalize_typographic_spacing,
        parse_transcript,
        punctuate_internal_spaces,
        render_body,
        repair_dangling_punctuation,
        segment_terminal,
        shorten_long_sentences,
        slice_segments,
        split_long_paragraph,
        strip_prose_punctuation,
        structural_title_incomplete,
    )

__all__ = [
    "BODY_MARKER",
    "ASCII_WORD",
    "CONTINUATION_ENDINGS",
    "CONTINUATION_STARTS",
    "HEADLINE_ACTION",
    "HEADLINE_BAD_START",
    "LONG_SENTENCE_BREAK_MARKERS",
    "MARKDOWN_HEADING",
    "NEW_SENTENCE_STARTS",
    "ParsedTranscript",
    "PROSE_PUNCTUATION",
    "Segment",
    "SOURCE_OR_DATE_START",
    "STRONG_CONTINUATION_STARTS",
    "STRUCTURAL_HEADING",
    "TERMINAL_PUNCTUATION",
    "VERSION_LINE",
    "boundary_map",
    "clause_boundary",
    "content_key",
    "content_positions",
    "gate",
    "is_decimal_or_domain_dot",
    "is_heading_candidate",
    "load_raw_segments",
    "looks_like_question",
    "metrics",
    "normalize_existing_punctuation",
    "normalize_typographic_spacing",
    "parse_transcript",
    "punctuate_internal_spaces",
    "render_body",
    "repair_dangling_punctuation",
    "replace_version_line",
    "segment_terminal",
    "shorten_long_sentences",
    "sha256_file",
    "slice_segments",
    "split_long_paragraph",
    "strip_prose_punctuation",
    "structural_title_incomplete",
    "update_review",
    "process_episode",
    "main",
]

try:
    from transcript_reformat.detector import sha256_file
    from transcript_reformat.rules import VERSION_LINE, replace_version_line
except ModuleNotFoundError:
    from scripts.transcript_reformat.detector import sha256_file
    from scripts.transcript_reformat.rules import VERSION_LINE, replace_version_line


def update_review(*args: Any, **kwargs: Any) -> None:
    """Compatibility wrapper for the extracted review update workflow."""
    try:
        from transcript_reformat_cli import update_review as implementation
    except ModuleNotFoundError:
        from scripts.transcript_reformat_cli import update_review as implementation

    implementation(*args, **kwargs)


def process_episode(*args: Any, **kwargs: Any) -> dict[str, Any]:
    """Compatibility wrapper for the extracted episode workflow."""
    try:
        from transcript_reformat_cli import process_episode as implementation
    except ModuleNotFoundError:
        from scripts.transcript_reformat_cli import process_episode as implementation

    return implementation(*args, **kwargs)


def main() -> None:
    """Compatibility CLI entry point delegated to the workflow module."""
    try:
        from transcript_reformat_cli import main as implementation
    except ModuleNotFoundError:
        from scripts.transcript_reformat_cli import main as implementation

    implementation()


if __name__ == "__main__":
    main()
