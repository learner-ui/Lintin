PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS corpus_podcast_memberships (
    corpus_id INTEGER NOT NULL REFERENCES search_corpora(id) ON DELETE CASCADE,
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    discovery_source TEXT NOT NULL,
    added_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY(corpus_id, podcast_id)
);

INSERT OR IGNORE INTO corpus_podcast_memberships(
    corpus_id, podcast_id, discovery_source, added_at, last_seen_at
)
SELECT
    membership.corpus_id,
    episode.podcast_id,
    MIN(membership.discovery_source),
    MIN(membership.added_at),
    MAX(membership.last_seen_at)
FROM corpus_episode_memberships membership
JOIN episodes episode ON episode.id=membership.episode_id
GROUP BY membership.corpus_id, episode.podcast_id;

CREATE INDEX IF NOT EXISTS idx_corpus_podcast_memberships_corpus
ON corpus_podcast_memberships(corpus_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS discovery_snapshots (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL,
    storefront TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('POPULAR_PODCASTS')),
    source_url TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
    fetched_at TEXT NOT NULL,
    expires_at TEXT,
    item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0),
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_discovery_snapshots_current
ON discovery_snapshots(kind, storefront, status, fetched_at DESC);

CREATE TABLE IF NOT EXISTS discovery_podcast_rankings (
    snapshot_id INTEGER NOT NULL REFERENCES discovery_snapshots(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 1),
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    categories_json TEXT NOT NULL DEFAULT '[]',
    provider_score REAL,
    PRIMARY KEY(snapshot_id, position),
    UNIQUE(snapshot_id, podcast_id)
);

CREATE INDEX IF NOT EXISTS idx_discovery_podcast_rankings_podcast
ON discovery_podcast_rankings(podcast_id, snapshot_id);
