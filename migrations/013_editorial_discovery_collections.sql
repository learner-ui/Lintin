PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS discovery_collections (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    image_url TEXT,
    curator_name TEXT,
    selection_basis TEXT NOT NULL DEFAULT 'manual_editorial_v1',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_published INTEGER NOT NULL DEFAULT 1 CHECK (is_published IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_discovery_collections_published
ON discovery_collections(is_published, sort_order, id);

CREATE TABLE IF NOT EXISTS discovery_collection_podcasts (
    collection_id TEXT NOT NULL REFERENCES discovery_collections(id) ON DELETE CASCADE,
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 1),
    editorial_note TEXT,
    added_at TEXT NOT NULL,
    PRIMARY KEY(collection_id, podcast_id),
    UNIQUE(collection_id, position)
);

CREATE INDEX IF NOT EXISTS idx_discovery_collection_podcasts_position
ON discovery_collection_podcasts(collection_id, position);
