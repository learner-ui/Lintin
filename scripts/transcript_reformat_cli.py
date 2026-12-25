"""Compatibility exports for the transcript reformat package."""

from __future__ import annotations

try:
    from transcript_reformat.cli import main, process_episode, update_review
except ModuleNotFoundError:
    from scripts.transcript_reformat.cli import main, process_episode, update_review

__all__ = ["main", "process_episode", "update_review"]


if __name__ == "__main__":
    main()
