PRAGMA foreign_keys = OFF;

ALTER TABLE episode_import_metadata RENAME TO episode_import_metadata_old;

CREATE TABLE episode_import_metadata (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL
        CHECK (source_type IN ('local_upload', 'youtube', 'xiaoyuzhou', 'rss', 'apple')),
    source_url TEXT,
    request_url TEXT,
    visibility TEXT NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'public')),
    keywords_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(keywords_json)),
    speakers_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(speakers_json)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT INTO episode_import_metadata(
    episode_id, source_type, source_url, request_url, visibility,
    keywords_json, speakers_json, created_at, updated_at
)
SELECT episode_id, source_type, source_url, NULL, 'private',
       keywords_json, speakers_json, created_at, updated_at
FROM episode_import_metadata_old;

DROP TABLE episode_import_metadata_old;

CREATE INDEX IF NOT EXISTS idx_episode_import_metadata_request
ON episode_import_metadata(request_url, updated_at DESC);

PRAGMA foreign_keys = ON;
