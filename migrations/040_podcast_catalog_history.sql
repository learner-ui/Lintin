CREATE TABLE IF NOT EXISTS podcast_catalog_history (
    podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id),
    source_url TEXT,
    source_kind TEXT,
    source_offset INTEGER NOT NULL DEFAULT 0,
    pending_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'unknown',
    terminal_status TEXT NOT NULL DEFAULT 'exhausted',
    checked_at TEXT,
    lease_token TEXT,
    lease_until TEXT,
    request_key TEXT,
    result_json TEXT,
    error_message TEXT
);
CREATE TABLE IF NOT EXISTS podcast_catalog_history_requests (
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id),
    request_key TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(podcast_id, request_key)
);
