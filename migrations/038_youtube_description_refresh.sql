CREATE TABLE youtube_description_refresh (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    checked_at REAL,
    next_attempt REAL NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    error_type TEXT,
    description_sha256 TEXT
);

-- Only changed descriptions are retained; no media or user membership is touched.
CREATE TABLE youtube_description_revisions (
    id INTEGER PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    changed_at REAL NOT NULL,
    old_description TEXT NOT NULL,
    new_sha256 TEXT NOT NULL
);
