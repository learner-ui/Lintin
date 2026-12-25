PRAGMA foreign_keys = ON;

ALTER TABLE asr_runs ADD COLUMN episode_id INTEGER REFERENCES episodes(id) ON DELETE SET NULL;

UPDATE asr_runs
SET episode_id = (
    SELECT processing_jobs.episode_id
    FROM processing_jobs
    WHERE processing_jobs.id = asr_runs.processing_job_id
)
WHERE episode_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_asr_runs_episode_created
ON asr_runs(episode_id, created_at DESC);

UPDATE asr_provider_profiles
SET selected_model='mlx-community/whisper-large-v3-turbo', updated_at=CURRENT_TIMESTAMP
WHERE builtin_key='local' AND trim(selected_model)='';

PRAGMA optimize;
