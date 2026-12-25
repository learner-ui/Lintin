-- Private visibility is decided by access rows, not by an owner column (ADR 0001): the
-- same upload or private feed can be imported by several people, and system catalog
-- imports never create rows whatever their historical visibility default says.
-- Replaces the unused owner_user_id column that 049 added.
CREATE TABLE IF NOT EXISTS episode_private_access (
    user_id INTEGER NOT NULL,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (episode_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_episode_private_access_user
    ON episode_private_access(user_id, episode_id);
INSERT OR IGNORE INTO episode_private_access(user_id, episode_id, created_at)
SELECT 1, episode_id, created_at FROM episode_import_metadata
WHERE source_type='local_upload' OR (request_origin='user' AND visibility='private');

DROP INDEX IF EXISTS idx_episode_import_metadata_owner;
ALTER TABLE episode_import_metadata DROP COLUMN owner_user_id;
