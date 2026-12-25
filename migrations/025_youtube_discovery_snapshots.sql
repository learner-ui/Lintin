PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS discovery_episode_snapshots (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL,
    scope TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('POPULAR_EPISODES')),
    source_url TEXT NOT NULL,
    query_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(query_json)),
    status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
    fetched_at TEXT NOT NULL,
    expires_at TEXT,
    item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
    failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_discovery_episode_snapshots_current
ON discovery_episode_snapshots(kind, scope, status, fetched_at DESC);

CREATE TABLE IF NOT EXISTS discovery_episode_rankings (
    snapshot_id INTEGER NOT NULL REFERENCES discovery_episode_snapshots(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 1),
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    source_query TEXT NOT NULL,
    source_position INTEGER NOT NULL CHECK (source_position >= 1),
    provider_score REAL,
    PRIMARY KEY(snapshot_id, position),
    UNIQUE(snapshot_id, episode_id),
    UNIQUE(snapshot_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_discovery_episode_rankings_episode
ON discovery_episode_rankings(episode_id, snapshot_id);
