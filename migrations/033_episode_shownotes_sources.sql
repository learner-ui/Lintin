PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS episode_shownotes_sources (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL CHECK (source_type IN ('xiaoyuzhou')),
    source_url TEXT NOT NULL CHECK (length(trim(source_url)) > 0),
    shownotes_html TEXT NOT NULL CHECK (length(trim(shownotes_html)) > 0),
    shownotes_sha256 TEXT NOT NULL CHECK (length(shownotes_sha256) = 64),
    fetched_at TEXT NOT NULL
);
