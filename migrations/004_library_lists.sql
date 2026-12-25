PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_lists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_lists_updated
ON user_lists(updated_at DESC);

INSERT OR IGNORE INTO user_lists(name, description, created_at, updated_at)
SELECT DISTINCT list_name, NULL, updated_at, updated_at
FROM user_episode_state
WHERE list_name IS NOT NULL AND TRIM(list_name) != '';

PRAGMA optimize;
