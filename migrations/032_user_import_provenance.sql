PRAGMA foreign_keys = ON;

-- A request URL alone cannot tell a user-pasted import apart from a
-- discovery/validation job.  Keep a stable identity and an explicit origin
-- on the episode-level projection so the Imports partition has a durable
-- user-intent predicate.
ALTER TABLE episode_import_metadata ADD COLUMN import_request_id TEXT;
ALTER TABLE episode_import_metadata ADD COLUMN request_origin TEXT NOT NULL DEFAULT 'unknown'
    CHECK (request_origin IN ('unknown', 'system', 'user'));

CREATE INDEX IF NOT EXISTS idx_episode_import_metadata_user_request
ON episode_import_metadata(request_origin, import_request_id, created_at DESC);
