PRAGMA foreign_keys = OFF;

ALTER TABLE feed_sync_states RENAME TO feed_sync_states_legacy_021;
DROP INDEX IF EXISTS idx_feed_sync_due;

CREATE TABLE feed_sync_states (
    id INTEGER PRIMARY KEY,
    source_url TEXT NOT NULL UNIQUE,
    resolved_feed_url TEXT,
    podcast_id INTEGER REFERENCES podcasts(id) ON DELETE SET NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'IDLE'
        CHECK (status IN ('IDLE', 'RUNNING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED', 'STALE')),
    etag TEXT,
    last_modified TEXT,
    last_http_status INTEGER,
    not_modified_count INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT,
    last_success_at TEXT,
    next_check_at TEXT,
    lease_owner TEXT,
    lease_expires_at TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT INTO feed_sync_states(
    source_url, resolved_feed_url, podcast_id, enabled, status,
    etag, last_modified, last_checked_at, last_success_at, next_check_at,
    consecutive_failures, error_message, created_at, updated_at
)
SELECT
    podcast.feed_url,
    podcast.feed_url,
    legacy.podcast_id,
    1,
    legacy.status,
    legacy.etag,
    legacy.last_modified,
    legacy.last_checked_at,
    legacy.last_success_at,
    legacy.next_check_at,
    legacy.consecutive_failures,
    legacy.error_message,
    COALESCE(legacy.last_success_at, legacy.last_checked_at, legacy.updated_at),
    legacy.updated_at
FROM feed_sync_states_legacy_021 legacy
JOIN podcasts podcast ON podcast.id=legacy.podcast_id;

DROP TABLE feed_sync_states_legacy_021;

CREATE INDEX idx_feed_sync_due
ON feed_sync_states(enabled, status, next_check_at);

CREATE INDEX idx_feed_sync_lease
ON feed_sync_states(status, lease_expires_at);

CREATE INDEX idx_feed_sync_podcast
ON feed_sync_states(podcast_id);

PRAGMA foreign_keys = ON;
