"""Bounded transcript review sampling projections.

This module owns risk-based snippet selection without calling providers.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from podcast_news_lab.db import Database


def build_review_snippets(
    database: Database,
    episode_id: int,
    sections: list[dict[str, Any]],
    outline: list[dict[str, Any]],
    *,
    truncate_text: Callable[[str, int], str],
    limit: int = 4,
) -> list[dict[str, Any]]:
    """Build a bounded, high-risk sample without sending the full transcript."""

    start_by_title = {
        str(item["title"]): float(item["start_seconds"])
        for item in outline
        if item.get("start_seconds") is not None
    }
    known_starts = sorted(start_by_title.values())
    corrected_windows: list[dict[str, Any]] = []
    for section in sections:
        title = str(section["title"])
        start = 0.0 if title == "开场" else start_by_title.get(title)
        if start is None:
            continue
        end = next((value for value in known_starts if value > start), None)
        body = "\n".join(str(item) for item in section.get("paragraphs") or [])
        if body:
            corrected_windows.append({"title": title, "start": start, "end": end, "text": body})

    with database.connect() as connection:
        rows = connection.execute(
            """
            SELECT start_seconds, end_seconds, text, confidence
            FROM segments WHERE episode_id=? ORDER BY start_seconds
            """,
            (episode_id,),
        ).fetchall()
    if not rows:
        return []

    candidates: list[tuple[int, int, set[str]]] = []
    for index, row in enumerate(rows):
        raw = str(row["text"] or "")
        reasons: set[str] = set()
        score = 0
        if re.search(r"\d", raw):
            reasons.add("数字/日期/金额")
            score += 8
        if re.search(r"[A-Za-z][A-Za-z0-9.+-]*", raw):
            reasons.add("英文/专名")
            score += 7
        if any(token in raw for token in ("美元", "亿元", "万元", "%", "百分之", "月费")):
            reasons.add("金额/比例")
            score += 5
        if re.search(r"[？?][，,]|[！!][，,]|\s{2,}", raw):
            reasons.add("标点/断句")
            score += 6
        confidence = row["confidence"]
        if confidence is not None and float(confidence) < 0.80:
            reasons.add("低置信度")
            score += 6
        if score:
            candidates.append((score, index, reasons))

    # Spoken headings and transitions are a known omission risk, so sample every
    # available heading boundary before adding other high-risk spans.
    selected: list[tuple[int, set[str]]] = []
    for item in outline:
        if item.get("start_seconds") is None:
            continue
        start = float(item["start_seconds"])
        index = min(
            range(len(rows)),
            key=lambda value: abs(float(rows[value]["start_seconds"]) - start),
        )
        if all(abs(index - existing[0]) > 1 for existing in selected):
            selected.append((index, {"口播标题/转场"}))
        if len(selected) >= limit:
            break

    for _, index, reasons in sorted(candidates, key=lambda item: (-item[0], item[1])):
        if all(abs(index - existing[0]) > 1 for existing in selected):
            selected.append((index, reasons))
        if len(selected) >= limit:
            break

    # A sparse episode still gets bounded beginning/middle/end coverage.
    for index in (0, len(rows) // 2, len(rows) - 1):
        if all(abs(index - existing[0]) > 1 for existing in selected):
            selected.append((index, {"覆盖抽样"}))
        if len(selected) >= min(limit, 3):
            break

    snippets: list[dict[str, Any]] = []
    for index, reasons in sorted(selected[:limit], key=lambda item: item[0]):
        center_start = float(rows[index]["start_seconds"])
        window_start = max(0.0, center_start - 12.0)
        window_end = float(rows[index]["end_seconds"]) + 20.0
        nearby = [
            row
            for row in rows
            if float(row["end_seconds"]) >= window_start
            and float(row["start_seconds"]) <= window_end
        ]
        raw_text = "".join(str(row["text"] or "").strip() for row in nearby)
        corrected = next(
            (
                window
                for window in corrected_windows
                if center_start >= float(window["start"])
                and (window["end"] is None or center_start < float(window["end"]))
            ),
            None,
        )
        snippets.append(
            {
                "start_seconds": float(nearby[0]["start_seconds"]),
                "end_seconds": float(nearby[-1]["end_seconds"]),
                "risk_reasons": sorted(reasons),
                "heading": corrected["title"] if corrected else None,
                "corrected_excerpt": truncate_text(
                    str(corrected["text"]) if corrected else "", 720
                ),
                "raw_asr_excerpt": truncate_text(raw_text, 720),
            }
        )
    return snippets
