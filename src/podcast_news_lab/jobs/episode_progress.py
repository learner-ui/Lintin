"""Episode processing estimates and activity projected from existing run evidence."""

from __future__ import annotations

import json
import math
from datetime import UTC, datetime
from typing import Any


def _timestamp(value: Any) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed
    except ValueError:
        return None


def estimated_progress(
    job: dict[str, Any], duration_seconds: float | None, *, now: datetime
) -> dict[str, Any]:
    """Estimate elapsed work, never claim that an opaque provider is 68% done.

    The duration budget is a coarse reading-workflow estimate, not provider
    telemetry. Persisted job timestamps make refresh and another tab agree.
    Only a successful job can reach 100; a slow or failed job cannot fake it.
    """
    ai_only = job["kind"] == "EPISODE_AI_PIPELINE"
    try:
        duration = float(duration_seconds or 0)
    except (TypeError, ValueError):
        duration = 0
    if not math.isfinite(duration) or duration <= 0:
        budget = 180 if ai_only else 300
    else:
        budget = round(min(3600, max(90 if ai_only else 180, duration / (12 if ai_only else 4))))
    status = job["status"]
    started = _timestamp(job.get("started_at"))
    # Legacy failures may lack finished_at. Freeze at their last persisted
    # timestamp rather than advancing a stopped task on every read.
    end = _timestamp(job.get("finished_at"))
    if end is None:
        end = now if status == "RUNNING" else _timestamp(job.get("updated_at")) or started
    elapsed = max(0, (end - started).total_seconds()) if started and end else 0
    if status == "PENDING":
        elapsed = 0
    progress = (
        90 * elapsed / budget
        if elapsed <= budget
        else 90 + 9 * (1 - math.exp(-(elapsed - budget) / budget))
    )
    return {
        "progress": 100 if status == "SUCCEEDED" else (
            0 if status == "PENDING" else min(98, int(progress))
        ),
        "progress_is_estimate": status != "SUCCEEDED",
        "estimated_duration_seconds": budget,
        "elapsed_seconds": round(elapsed, 1),
    }


def _metadata(row: dict[str, Any]) -> dict[str, Any]:
    try:
        citations = json.loads(row.get("citations_json") or "[]")
        return (
            citations[0]
            if isinstance(citations, list) and citations and isinstance(citations[0], dict)
            else {}
        )
    except (ValueError, TypeError, KeyError):
        return {}


def _batch_activity(
    rows: list[dict[str, Any]], *, phase: str, index_key: str, count_key: str
) -> dict[str, Any]:
    latest: dict[int, dict[str, Any]] = {}
    count = 0
    for row in rows:
        meta = _metadata(row)
        try:
            index, total = int(meta[index_key]), int(meta[count_key])
        except (KeyError, TypeError, ValueError):
            continue
        if not 1 <= index <= total:
            continue
        count = max(count, total)
        latest[index] = row
    completed = sum(row["status"] == "SUCCEEDED" for row in latest.values())
    running = [index for index, row in latest.items() if row["status"] == "RUNNING"]
    # Reused checkpoints may have no run in this attempt. Show the last observed
    # batch rather than inventing a next index from the number of new successes.
    current = min(running) if running else next(reversed(latest), 0)
    return {
        "activity": phase,
        "batch_index": current or None,
        "batch_count": count or None,
        "batch_completed": completed if count else None,
        "stage_detail": f"第 {current}/{count} 批" if count else None,
    }


def episode_activity(
    job: dict[str, Any], artifacts: dict[str, str], runs: list[dict[str, Any]],
    asr_status: str | None = None,
) -> dict[str, Any]:
    """Read only this attempt's runs; prior artifacts do not outrank active ASR."""
    result: dict[str, Any] = {
        "stage": "queued", "activity": "queued", "stage_detail": None,
        "batch_index": None, "batch_count": None, "batch_completed": None,
    }
    if job["status"] in {"SUCCEEDED", "FAILED", "STALE"}:
        stage = "completed" if job["status"] == "SUCCEEDED" else "failed"
        return {**result, "stage": stage, "activity": stage}
    if job["status"] != "RUNNING":
        return result
    if artifacts.get("audio") == "in_progress":
        return {**result, "stage": "downloading_audio", "activity": "downloading_audio"}
    if job.get("stage") == "PREPARING_AUDIO" and artifacts.get("audio") != "succeeded":
        return {**result, "stage": "preparing_audio", "activity": "preparing_audio"}
    if asr_status in {"PENDING", "RUNNING"}:
        return {**result, "stage": "transcribing", "activity": "transcribing"}
    knowledge = [row for row in runs if row["task"].startswith("knowledge")]
    if knowledge:
        task = knowledge[-1]["task"]
        phase = {
            "knowledge.plan": "planning_content", "knowledge.draft": "drafting_content",
            "knowledge.edit": "editing_content", "knowledge.map": "drafting_content",
            "knowledge.review": "editing_content",
            "knowledge.summary": "summarizing_content", "knowledge.reduce": "summarizing_content",
            "knowledge": "summarizing_content",
        }.get(task, "drafting_content")
        current = [row for row in knowledge if row["task"] == task]
        batch = _batch_activity(
            current, phase=phase,
            index_key="chunk_index" if task == "knowledge.map" else "batch_index",
            count_key="chunk_count" if task == "knowledge.map" else "batch_count",
        )
        if task in {"knowledge", "knowledge.reduce"} and current[-1]["status"] == "SUCCEEDED":
            return {**result, "stage": "finalizing", "activity": "publishing_content"}
        return {**result, **batch, "stage": "generating_knowledge"}
    cleanup = [row for row in runs if row["task"] == "transcript.cleanup"]
    if cleanup:
        return {**result, **_batch_activity(
            cleanup, phase="cleaning_transcript", index_key="batch_index", count_key="batch_count"
        ), "stage": "cleaning_transcript"}
    if job["kind"] == "EPISODE_AI_PIPELINE" or asr_status == "SUCCEEDED":
        stage = "cleaning_transcript"
    elif artifacts.get("audio") == "in_progress":
        stage = "downloading_audio"
    elif (
        job["kind"] == "ASR_EPISODE_TRANSCRIPTION" and artifacts.get("audio") == "succeeded"
    ) or artifacts.get("transcript_raw") == "in_progress":
        stage = "transcribing"
    elif artifacts.get("transcript_raw") == "succeeded":
        stage = "finalizing"
    elif artifacts.get("audio") == "succeeded":
        stage = "loading_model"
    else:
        stage = "preparing_audio"
    return {**result, "stage": stage, "activity": stage}
