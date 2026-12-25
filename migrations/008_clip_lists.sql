PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS clip_list_memberships (
    clip_id TEXT PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
    list_id INTEGER NOT NULL REFERENCES user_lists(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_clip_list_memberships_list
ON clip_list_memberships(list_id, updated_at DESC);

PRAGMA optimize;
