PRAGMA foreign_keys = ON;

ALTER TABLE processing_jobs ADD COLUMN asr_job_identity TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_processing_jobs_asr_identity
ON processing_jobs(asr_job_identity)
WHERE asr_job_identity IS NOT NULL;

CREATE TABLE IF NOT EXISTS asr_runs (
    id TEXT PRIMARY KEY,
    processing_job_id TEXT NOT NULL REFERENCES processing_jobs(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL CHECK (attempt >= 1),
    confirmation_id TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL CHECK (purpose IN ('PAID_VERIFICATION', 'EPISODE_TRANSCRIPTION')),
    provider_profile_id INTEGER REFERENCES asr_provider_profiles(id) ON DELETE SET NULL,
    credential_id INTEGER REFERENCES asr_provider_credentials(id) ON DELETE SET NULL,
    provider_type TEXT NOT NULL,
    model TEXT NOT NULL,
    audio_sha256 TEXT NOT NULL CHECK (
        length(audio_sha256) = 64 AND audio_sha256 NOT GLOB '*[^0-9a-f]*'
    ),
    config_sha256 TEXT NOT NULL CHECK (
        length(config_sha256) = 64 AND config_sha256 NOT GLOB '*[^0-9a-f]*'
    ),
    status TEXT NOT NULL CHECK (status IN ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'STOPPED')),
    request_outcome TEXT CHECK (
        request_outcome IS NULL OR request_outcome IN (
            'not_submitted', 'rejected', 'accepted', 'unknown'
        )
    ),
    error_category TEXT CHECK (
        error_category IS NULL OR error_category IN (
            'authentication', 'rate_limited', 'invalid_request', 'transient',
            'provider_failure', 'cancelled', 'unknown'
        )
    ),
    safe_to_failover INTEGER CHECK (safe_to_failover IS NULL OR safe_to_failover IN (0, 1)),
    requested_language TEXT,
    detected_language TEXT,
    audio_duration_seconds REAL NOT NULL CHECK (audio_duration_seconds > 0),
    latency_ms INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
    network_request_performed INTEGER NOT NULL DEFAULT 0
        CHECK (network_request_performed IN (0, 1)),
    audio_uploaded INTEGER NOT NULL DEFAULT 0 CHECK (audio_uploaded IN (0, 1)),
    provider_request_id_sha256 TEXT CHECK (
        provider_request_id_sha256 IS NULL OR (
            length(provider_request_id_sha256) = 64
            AND provider_request_id_sha256 NOT GLOB '*[^0-9a-f]*'
        )
    ),
    provider_request_id_hint TEXT,
    capabilities_json TEXT NOT NULL DEFAULT '{}'
        CHECK (json_valid(capabilities_json) AND json_type(capabilities_json) = 'object'),
    transcript_sha256 TEXT CHECK (
        transcript_sha256 IS NULL OR (
            length(transcript_sha256) = 64 AND transcript_sha256 NOT GLOB '*[^0-9a-f]*'
        )
    ),
    word_count INTEGER CHECK (word_count IS NULL OR word_count >= 0),
    segment_count INTEGER CHECK (segment_count IS NULL OR segment_count >= 0),
    speaker_count INTEGER CHECK (speaker_count IS NULL OR speaker_count >= 0),
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    error_message TEXT,
    UNIQUE(processing_job_id, attempt)
);

CREATE INDEX IF NOT EXISTS idx_asr_runs_job_attempt
ON asr_runs(processing_job_id, attempt DESC);

CREATE INDEX IF NOT EXISTS idx_asr_runs_profile_created
ON asr_runs(provider_profile_id, created_at DESC);

PRAGMA optimize;
