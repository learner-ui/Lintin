"""Lexical invariants and human-readable diffs for reformat plans."""

from __future__ import annotations

import difflib

try:
    from transcript_readability import content_key, parse_transcript
except ModuleNotFoundError:
    from scripts.transcript_readability import content_key, parse_transcript


def assert_content_sequence_preserved(
    before_body: str,
    after_text: str,
    *,
    episode_id: int,
) -> None:
    before_key = content_key(before_body)
    after_key = content_key(parse_transcript(after_text).body)
    if before_key == after_key:
        return
    matcher = difflib.SequenceMatcher(a=before_key, b=after_key, autojunk=False)
    raise ValueError(f"episode {episode_id}: content sequence changed; ratio={matcher.ratio():.6f}")


def unified_diff(before_text: str, after_text: str) -> str:
    return "".join(
        difflib.unified_diff(
            before_text.splitlines(keepends=True),
            after_text.splitlines(keepends=True),
            fromfile="before.corrected.md",
            tofile="after.corrected.md",
        )
    )
