PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_episode_state (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    queued INTEGER NOT NULL DEFAULT 0,
    list_name TEXT,
    play_position_seconds REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS highlights (
    id INTEGER PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    start_seconds REAL,
    end_seconds REAL,
    selected_text TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clips (
    id TEXT PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    start_seconds REAL NOT NULL,
    end_seconds REAL NOT NULL,
    title TEXT NOT NULL,
    path TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    error_message TEXT
);

CREATE TABLE IF NOT EXISTS episode_insights (
    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
    source_sha256 TEXT NOT NULL,
    summary TEXT NOT NULL,
    outline_json TEXT NOT NULL,
    mindmap_json TEXT NOT NULL,
    keywords_json TEXT NOT NULL,
    generator TEXT NOT NULL,
    generated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processing_jobs (
    id TEXT PRIMARY KEY,
    episode_id INTEGER REFERENCES episodes(id) ON DELETE CASCADE,
    podcast_id INTEGER REFERENCES podcasts(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    command_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    log_path TEXT,
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_episode_state_flags
ON user_episode_state(starred, completed, queued);

CREATE INDEX IF NOT EXISTS idx_highlights_episode_time
ON highlights(episode_id, start_seconds);

CREATE INDEX IF NOT EXISTS idx_clips_episode_created
ON clips(episode_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_status_created
ON processing_jobs(status, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS segment_search USING fts5(
    text,
    content='segments',
    content_rowid='id',
    tokenize='trigram'
);

INSERT INTO segment_search(segment_search) VALUES ('rebuild');

CREATE TRIGGER IF NOT EXISTS segments_search_insert
AFTER INSERT ON segments BEGIN
    INSERT INTO segment_search(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS segments_search_delete
AFTER DELETE ON segments BEGIN
    INSERT INTO segment_search(segment_search, rowid, text)
    VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS segments_search_update
AFTER UPDATE OF text ON segments BEGIN
    INSERT INTO segment_search(segment_search, rowid, text)
    VALUES ('delete', old.id, old.text);
    INSERT INTO segment_search(rowid, text) VALUES (new.id, new.text);
END;

PRAGMA optimize;
