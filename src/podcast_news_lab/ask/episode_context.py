"""Current-episode transcript windows for conversational reading, not library search."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


class EpisodeChatUnavailable(ValueError):
    """An actionable local precondition failure, safe to show to the listener."""


def transcript_citations(context: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Keep all spoken text, grouping consecutive playback clauses into citeable passages."""
    episode = context["episode"]
    citations: list[dict[str, Any]] = []
    pending: list[Mapping[str, Any]] = []

    def flush() -> None:
        if not pending:
            return
        citations.append(
            {
                "episode_id": int(episode["id"]),
                "episode_title": str(episode["title"]),
                "podcast_title": str(episode["podcast_title"]),
                "podcast_image_url": episode.get("podcast_image_url"),
                "start_seconds": float(pending[0]["start_seconds"]),
                "end_seconds": float(pending[-1]["end_seconds"]),
                "text": " ".join(str(row["text"]).strip() for row in pending),
                "speaker": pending[0].get("speaker"),
                "source_layer": context.get("source_layer", "corrected"),
                "sentence_ids": [row["id"] for row in pending],
            }
        )
        pending.clear()

    size = 0
    for row in context.get("sentences", []):
        if not str(row.get("text") or "").strip():
            continue
        if pending and row.get("speaker") != pending[0].get("speaker"):
            flush()
            size = 0
        pending.append(row)
        size += len(str(row["text"]))
        # End only at a source sentence, not in the middle of a playback clause.
        if (
            size >= 60 or float(row["end_seconds"]) - float(pending[0]["start_seconds"]) >= 15
        ) and (str(row["text"]).rstrip().endswith(("。", "！", "？", ".", "!", "?", '"', "”"))):
            flush()
            size = 0
    flush()
    return citations


def citation_blocks(citations: list[dict[str, Any]]) -> str:
    identity = f"{citations[0]['podcast_title']} / {citations[0]['episode_title']}\n\n"
    return identity + "\n\n".join(
        f"[{index}] 时间：{float(item['start_seconds']):.2f} 秒\n原文：{item['text']}"
        for index, item in enumerate(citations, 1)
    )
