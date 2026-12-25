from datetime import UTC, datetime, timedelta

import pytest

from podcast_news_lab.jobs.episode_progress import episode_activity, estimated_progress

START = datetime(2026, 9, 13, 12, tzinfo=UTC)


def job(**overrides):
    return {
        "kind": "ASR_EPISODE_TRANSCRIPTION", "status": "RUNNING",
        "started_at": START.isoformat(), **overrides,
    }


@pytest.mark.parametrize("kind", ["ASR_EPISODE_TRANSCRIPTION", "EPISODE_AI_PIPELINE"])
def test_fresh_task_starts_at_zero_and_only_success_reaches_100(kind):
    current = job(kind=kind)
    beginning = estimated_progress(current, 848, now=START)
    assert beginning["progress"] == 0
    assert beginning["progress_is_estimate"] is True
    values = [estimated_progress(current, 848, now=START + timedelta(seconds=t))["progress"]
              for t in [0, 15, 30, 120, 300, 3600]]
    assert values == sorted(values)
    assert values[0] < values[1] < values[2]
    assert values[-1] < 100
    assert estimated_progress(job(status="SUCCEEDED"), 848, now=START)["progress"] == 100


def test_estimate_survives_refresh_and_slows_after_budget():
    current = job()
    before = estimated_progress(current, 1200, now=START + timedelta(seconds=150))
    refreshed = estimated_progress(dict(current), 1200, now=START + timedelta(seconds=150))
    assert before == refreshed
    assert before["progress"] == 45
    assert before["estimated_duration_seconds"] == 300
    at_budget = estimated_progress(current, 1200, now=START + timedelta(seconds=300))
    later = estimated_progress(current, 1200, now=START + timedelta(seconds=600))
    assert at_budget["progress"] == 90
    assert 90 < later["progress"] < 99


@pytest.mark.parametrize("status", ["FAILED", "STALE"])
@pytest.mark.parametrize("end_key", ["finished_at", "updated_at", None])
def test_terminal_failure_freezes_even_for_legacy_rows(status, end_key):
    current = job(status=status)
    if end_key:
        current[end_key] = (START + timedelta(seconds=60)).isoformat()
    first = estimated_progress(current, 1200, now=START + timedelta(seconds=120))
    later = estimated_progress(current, 1200, now=START + timedelta(days=1))
    assert first == later
    assert first["progress"] == (18 if end_key else 0)


@pytest.mark.parametrize("duration", [None, 0, -1, float("nan"), float("inf"), "unknown"])
def test_missing_or_bad_duration_uses_bounded_estimate(duration):
    result = estimated_progress(job(), duration, now=START)
    assert result["estimated_duration_seconds"] == 300
    assert result["progress"] == 0


def test_pending_and_missing_start_do_not_inherit_historical_elapsed_time():
    for current in [job(status="PENDING"), job(started_at=None), job(started_at="invalid")]:
        result = estimated_progress(current, 1200, now=START + timedelta(days=1))
        assert result["progress"] == result["elapsed_seconds"] == 0
    assert estimated_progress(job(), 1200, now=START - timedelta(seconds=1))["progress"] == 0


def run(task, status="RUNNING", metadata="[]"):
    return {"task": task, "status": status, "citations_json": metadata}


@pytest.mark.parametrize(("task", "activity"), [
    ("knowledge.plan", "planning_content"), ("knowledge.draft", "drafting_content"),
    ("knowledge.edit", "editing_content"), ("knowledge.summary", "summarizing_content"),
])
def test_reading_pipeline_reports_actual_activity(task, activity):
    result = episode_activity(job(), {}, [run(task)])
    assert result["stage"] == "generating_knowledge"
    assert result["activity"] == activity


def test_active_asr_outranks_old_published_artifacts():
    result = episode_activity(job(), {
        "transcript_raw": "succeeded", "transcript_corrected": "succeeded",
    }, [], "RUNNING")
    assert result["stage"] == "transcribing"
    ai_result = episode_activity(job(kind="EPISODE_AI_PIPELINE"), {}, [])
    assert ai_result["stage"] == "cleaning_transcript"


def test_batch_counts_deduplicate_retries_and_ignore_malformed_metadata():
    rows = [
        run("knowledge.edit", "FAILED", '[{"batch_index":1,"batch_count":3}]'),
        run("knowledge.edit", "SUCCEEDED", '[{"batch_index":1,"batch_count":3}]'),
        run("knowledge.edit", "SUCCEEDED", '[{"batch_index":1,"batch_count":3}]'),
        run("knowledge.edit", "FAILED", '[{"batch_index":2,"batch_count":3}]'),
        run("knowledge.edit", "RUNNING", '[{"batch_index":2,"batch_count":3}]'),
        run("knowledge.edit", metadata="{}"),
        run("knowledge.edit", metadata="not-json"),
    ]
    result = episode_activity(job(), {}, rows)
    assert result["batch_index"] == 2
    assert result["batch_count"] == 3
    assert result["batch_completed"] == 1
    assert result["stage_detail"] == "第 2/3 批"


def test_publication_is_not_complete_until_job_succeeds():
    result = episode_activity(job(), {}, [run("knowledge", "SUCCEEDED")])
    assert result["stage"] == "finalizing"
    assert result["activity"] == "publishing_content"
    assert episode_activity(job(status="SUCCEEDED"), {}, [])["stage"] == "completed"


def test_cached_batches_are_not_fabricated_as_current_attempt_successes():
    result = episode_activity(job(), {}, [
        run("knowledge.edit", "SUCCEEDED", '[{"batch_index":4,"batch_count":9}]')
    ])
    assert result["batch_completed"] == 1
    assert result["batch_index"] == 4
    assert result["batch_count"] == 9
