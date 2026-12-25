PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_podcast_state (
    podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0, 1)),
    notifications_enabled INTEGER NOT NULL DEFAULT 0 CHECK(notifications_enabled IN (0, 1)),
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS podcast_list_memberships (
    podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE,
    list_id INTEGER NOT NULL REFERENCES user_lists(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_podcast_list_memberships_list
ON podcast_list_memberships(list_id, updated_at DESC);

PRAGMA optimize;
