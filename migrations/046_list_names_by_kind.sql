-- Keep legacy mixed lists in the episode namespace. IDs and child memberships stay unchanged.
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE user_lists_scoped (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    kind TEXT CHECK (kind IS NULL OR kind IN ('episodes', 'podcasts', 'clips')),
    icon TEXT NOT NULL DEFAULT 'list-music'
);
INSERT INTO user_lists_scoped SELECT id,name,description,created_at,updated_at,kind,icon FROM user_lists;
DROP TABLE user_lists;
ALTER TABLE user_lists_scoped RENAME TO user_lists;
CREATE UNIQUE INDEX idx_user_lists_kind_name ON user_lists(COALESCE(kind, 'episodes'), name);
CREATE INDEX idx_user_lists_updated ON user_lists(updated_at DESC);
CREATE TEMP TABLE list_migration_integrity (errors INTEGER CHECK(errors=0));
INSERT INTO list_migration_integrity SELECT count(*) FROM pragma_foreign_key_check;
DROP TABLE list_migration_integrity;
COMMIT;
PRAGMA foreign_keys = ON;
