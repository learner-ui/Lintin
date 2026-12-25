PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS asr_provider_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    builtin_key TEXT UNIQUE,
    provider_type TEXT NOT NULL
        CHECK (provider_type IN ('elevenlabs', 'deepinfra', 'assemblyai', 'tingwu', 'local')),
    display_name TEXT NOT NULL,
    base_url TEXT NOT NULL DEFAULT '',
    selected_model TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    adapter_status TEXT NOT NULL
        CHECK (adapter_status IN ('available', 'planned')),
    capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(capabilities_json)),
    active_for_tasks_json TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(active_for_tasks_json)),
    last_probe_at TEXT,
    last_probe_status TEXT,
    last_probe_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asr_provider_credentials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id INTEGER NOT NULL REFERENCES asr_provider_profiles(id) ON DELETE CASCADE,
    secret_account TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    cooldown_until TEXT,
    last_error_category TEXT
        CHECK (last_error_category IS NULL OR last_error_category IN (
            'authentication', 'rate_limited', 'invalid_request', 'transient',
            'provider_failure', 'cancelled', 'unknown'
        )),
    last_request_outcome TEXT
        CHECK (last_request_outcome IS NULL OR last_request_outcome IN (
            'not_submitted', 'rejected', 'accepted', 'unknown'
        )),
    last_success_at TEXT,
    last_selected_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(profile_id, label COLLATE NOCASE)
);

CREATE INDEX IF NOT EXISTS idx_asr_credentials_ready
ON asr_provider_credentials(profile_id, enabled, cooldown_until, last_selected_at);

INSERT OR IGNORE INTO asr_provider_profiles(
    builtin_key, provider_type, display_name, base_url, selected_model,
    enabled, adapter_status, capabilities_json, active_for_tasks_json,
    created_at, updated_at
) VALUES
    (
        'elevenlabs', 'elevenlabs', 'ElevenLabs', 'https://api.elevenlabs.io/v1',
        'scribe_v2', 0, 'available',
        '["transcription","word_timestamps","segment_timestamps","speaker_diarization"]',
        '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    ),
    (
        'deepinfra', 'deepinfra', 'DeepInfra', 'https://api.deepinfra.com/v1/inference',
        'Qwen/Qwen3-ASR-1.7B', 0, 'planned',
        '["transcription","word_timestamps","segment_timestamps"]',
        '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    ),
    (
        'assemblyai', 'assemblyai', 'AssemblyAI', 'https://api.assemblyai.com/v2',
        'best', 0, 'planned',
        '["transcription","word_timestamps","segment_timestamps","speaker_diarization"]',
        '[]', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    ),
    (
        'local', 'local', 'Local ASR', '', 'mlx-community/whisper-large-v3-turbo',
        0, 'available',
        '["transcription","segment_timestamps"]', '[]',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    );

PRAGMA optimize;
