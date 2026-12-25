PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS ai_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    secret_account TEXT NOT NULL UNIQUE,
    provider_name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_mode TEXT NOT NULL DEFAULT 'auto'
        CHECK (api_mode IN ('auto', 'responses', 'chat_completions')),
    model TEXT NOT NULL,
    reasoning_effort TEXT NOT NULL DEFAULT 'default',
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
    last_tested_at TEXT,
    last_test_status TEXT,
    last_test_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO ai_providers(
    id, secret_account, provider_name, base_url, api_mode, model,
    reasoning_effort, enabled, is_active, last_tested_at, last_test_status,
    last_test_message, created_at, updated_at
)
SELECT id, 'default', provider_name, base_url, api_mode, model,
       reasoning_effort, enabled, 1, last_tested_at, last_test_status,
       last_test_message, created_at, updated_at
FROM ai_provider_settings
WHERE id = 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_providers_single_active
ON ai_providers(is_active)
WHERE is_active = 1;

ALTER TABLE ai_runs
ADD COLUMN provider_id INTEGER REFERENCES ai_providers(id);

UPDATE ai_runs SET provider_id = 1 WHERE provider_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_ai_runs_provider_started
ON ai_runs(provider_id, started_at DESC);

PRAGMA optimize;
