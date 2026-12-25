CREATE TABLE IF NOT EXISTS youtube_catalog_quarantine (
    episode_id INTEGER PRIMARY KEY,
    reason TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    archived_at TEXT NOT NULL,
    restored_at TEXT
);
