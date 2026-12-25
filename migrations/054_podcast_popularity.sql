-- Migration 054: public podcast popularity (ADR 0002). Only a signal for ordering equally
-- relevant search results: rows are not catalog records, link to nothing, carry no media,
-- and are replaced whole after each complete refresh of a provider's list.
CREATE TABLE IF NOT EXISTS podcast_popularity (
    provider TEXT NOT NULL,
    external_id TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    authors TEXT,
    rank INTEGER NOT NULL,
    avg_play_count REAL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (provider, external_id)
);

CREATE INDEX IF NOT EXISTS idx_podcast_popularity_name ON podcast_popularity(name_key);
