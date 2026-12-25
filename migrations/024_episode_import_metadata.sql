PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS episode_import_metadata (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL
        CHECK (source_type IN ('local_upload', 'youtube', 'xiaoyuzhou')),
    source_url TEXT,
    keywords_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
    speakers_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(speakers_json)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
