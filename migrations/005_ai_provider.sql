PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS ai_provider_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    provider_name TEXT NOT NULL DEFAULT 'OpenAI Compatible',
    base_url TEXT NOT NULL DEFAULT '',
    api_mode TEXT NOT NULL DEFAULT 'auto'
        CHECK (api_mode IN ('auto', 'responses', 'chat_completions')),
    model TEXT NOT NULL DEFAULT '',
    reasoning_effort TEXT NOT NULL DEFAULT 'default',
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    last_tested_at TEXT,
    last_test_status TEXT,
    last_test_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_runs (
    id TEXT PRIMARY KEY,
    task TEXT NOT NULL,
    episode_id INTEGER REFERENCES episodes(id) ON DELETE CASCADE,
    question TEXT,
    input_sha256 TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_mode TEXT NOT NULL,
    model TEXT NOT NULL,
    reasoning_effort TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    latency_ms INTEGER,
    usage_json TEXT,
    citations_json TEXT,
    output_json TEXT,
    output_path TEXT,
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_runs_episode_task
ON ai_runs(episode_id, task, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_ai_runs_status
ON ai_runs(status, started_at DESC);

PRAGMA optimize;
