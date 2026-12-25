PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS podcasts (
    id INTEGER PRIMARY KEY,
    apple_collection_id TEXT,
    title TEXT NOT NULL,
    author TEXT,
    description TEXT,
    image_url TEXT,
    feed_url TEXT NOT NULL,
    resolved_at TEXT NOT NULL,
    raw_lookup_json TEXT,
    UNIQUE(feed_url)
);

CREATE TABLE IF NOT EXISTS episodes (
    id INTEGER PRIMARY KEY,
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    guid TEXT,
    episode_key TEXT NOT NULL,
    title TEXT NOT NULL,
    published_at TEXT NOT NULL,
    description TEXT,
    duration_seconds REAL,
    enclosure_url TEXT NOT NULL,
    enclosure_type TEXT,
    enclosure_declared_length INTEGER,
    episode_url TEXT,
    explicit TEXT,
    rss_item_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(podcast_id, episode_key)
);

CREATE TABLE IF NOT EXISTS selection_snapshots (
    id INTEGER PRIMARY KEY,
    run_id TEXT NOT NULL,
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    requested_count INTEGER NOT NULL,
    available_count INTEGER NOT NULL,
    selected_count INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(run_id, podcast_id)
);

CREATE TABLE IF NOT EXISTS selection_snapshot_items (
    snapshot_id INTEGER NOT NULL REFERENCES selection_snapshots(id) ON DELETE CASCADE,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    PRIMARY KEY(snapshot_id, position),
    UNIQUE(snapshot_id, episode_id)
);

CREATE TABLE IF NOT EXISTS artifacts (
    id INTEGER PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    sha256 TEXT,
    size_bytes INTEGER,
    status TEXT NOT NULL,
    model_or_tool_version TEXT,
    created_at TEXT NOT NULL,
    error_message TEXT,
    UNIQUE(episode_id, kind)
);

CREATE TABLE IF NOT EXISTS segments (
    id INTEGER PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    start_seconds REAL NOT NULL,
    end_seconds REAL NOT NULL,
    speaker TEXT,
    text TEXT NOT NULL,
    segment_type TEXT,
    topic TEXT,
    confidence REAL
);

CREATE TABLE IF NOT EXISTS stories (
    id INTEGER PRIMARY KEY,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    story_order INTEGER NOT NULL,
    story_type TEXT NOT NULL,
    title TEXT,
    topic TEXT,
    start_seconds REAL,
    end_seconds REAL,
    summary TEXT
);

CREATE TABLE IF NOT EXISTS sources (
    id INTEGER PRIMARY KEY,
    canonical_name TEXT NOT NULL,
    url TEXT,
    source_type TEXT,
    language TEXT,
    country_or_region TEXT
);

CREATE TABLE IF NOT EXISTS claims (
    id INTEGER PRIMARY KEY,
    story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
    claim_text TEXT NOT NULL,
    claim_type TEXT,
    source_id INTEGER REFERENCES sources(id),
    evidence_level TEXT,
    evidence_segment_id INTEGER REFERENCES segments(id),
    confidence REAL,
    is_inference INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    command TEXT NOT NULL,
    config_json TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    software_revision TEXT
);

CREATE INDEX IF NOT EXISTS idx_episodes_published ON episodes(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_episodes_title ON episodes(title);
CREATE INDEX IF NOT EXISTS idx_artifacts_status ON artifacts(kind, status);
CREATE INDEX IF NOT EXISTS idx_segments_episode_time ON segments(episode_id, start_seconds);
CREATE INDEX IF NOT EXISTS idx_stories_episode_order ON stories(episode_id, story_order);
CREATE INDEX IF NOT EXISTS idx_sources_name ON sources(canonical_name);
CREATE INDEX IF NOT EXISTS idx_claims_story ON claims(story_id);
