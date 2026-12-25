PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_episode_processing_requests (
    asr_run_id TEXT PRIMARY KEY REFERENCES asr_runs(id) ON DELETE CASCADE,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    actor_scope TEXT NOT NULL DEFAULT 'local_user'
        CHECK (actor_scope IN ('local_user', 'authenticated_user')),
    mode TEXT NOT NULL CHECK (mode IN ('draft', 'faithful', 'legacy')),
    include_ai INTEGER NOT NULL DEFAULT 0 CHECK (include_ai IN (0, 1)),
    requested_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_episode_processing_requests_episode
ON user_episode_processing_requests(episode_id, requested_at DESC);

-- Preserve only known user-confirmed historical episode runs. The two 2026-08-22
-- prefixes were internal Latest-population batches and must never become product facts.
INSERT OR IGNORE INTO user_episode_processing_requests(
    asr_run_id, episode_id, actor_scope, mode, include_ai, requested_at
)
SELECT id, episode_id, 'local_user', 'legacy', 0, created_at
FROM asr_runs
WHERE purpose='EPISODE_TRANSCRIPTION'
  AND episode_id IS NOT NULL
  AND status='SUCCEEDED'
  AND confirmation_id NOT LIKE 'obsidian-latest-%'
  AND confirmation_id NOT LIKE 'latest-local-%';

-- Stop the unfinished internal batch without deleting audio or transcript artifacts.
UPDATE asr_runs
SET status='STOPPED', request_outcome=COALESCE(request_outcome, 'not_submitted'),
    error_category='cancelled', safe_to_failover=0,
    network_request_performed=0, audio_uploaded=0,
    finished_at=COALESCE(finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    error_message='Stopped because this run was not initiated by a user action'
WHERE purpose='EPISODE_TRANSCRIPTION'
  AND status IN ('PENDING', 'RUNNING')
  AND (
      confirmation_id LIKE 'obsidian-latest-%'
      OR confirmation_id LIKE 'latest-local-%'
  );

UPDATE processing_jobs
SET status='FAILED',
    finished_at=COALESCE(finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    error_message='Stopped because this run was not initiated by a user action'
WHERE id IN (
    SELECT processing_job_id
    FROM asr_runs
    WHERE purpose='EPISODE_TRANSCRIPTION'
      AND error_category='cancelled'
      AND (
          confirmation_id LIKE 'obsidian-latest-%'
          OR confirmation_id LIKE 'latest-local-%'
      )
);

PRAGMA optimize;
