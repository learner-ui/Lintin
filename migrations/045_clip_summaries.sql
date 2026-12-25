CREATE TABLE clip_summaries (
    clip_id TEXT PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    input_sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
    summary_json TEXT,
    run_id TEXT,
    error TEXT,
    updated_at TEXT NOT NULL
);
