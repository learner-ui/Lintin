"""Freeze the current Web estimator's outputs for offline Native parity tests."""

import importlib.util
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location(
    "web_episode_progress", ROOT / "src/podcast_news_lab/jobs/episode_progress.py"
)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
start = datetime(2026, 10, 1, tzinfo=UTC)
cases = []
for ai_only in (False, True):
    for duration in (None, -1, 900, 7200, 100000):
        for status, elapsed, updated in (
            ("PENDING", 150, 20),
            ("RUNNING", 30, 0),
            ("RUNNING", 600, 0),
            ("RUNNING", 20000, 0),
            ("FAILED", 9999, 61.4),
            ("SUCCEEDED", 300, 250),
        ):
            job = dict(
                kind="EPISODE_AI_PIPELINE" if ai_only else "ASR_EPISODE_TRANSCRIPTION",
                status=status,
                started_at=start.isoformat(),
                updated_at=(start + timedelta(seconds=updated)).isoformat(),
            )
            result = module.estimated_progress(
                job, duration, now=start + timedelta(seconds=elapsed)
            )
            cases.append(
                dict(
                    status=status,
                    aiOnly=ai_only,
                    duration=duration,
                    startedAt=start.timestamp(),
                    updatedAt=start.timestamp() + updated,
                    now=start.timestamp() + elapsed,
                    expected=result,
                )
            )
out = ROOT / "apps/mobile/native/Tests/LintinCoreTests/Resources/EpisodeProgressParity.json"
out.write_text(json.dumps(cases, indent=2) + "\n")
print(f"Exported {len(cases)} Web progress cases")
