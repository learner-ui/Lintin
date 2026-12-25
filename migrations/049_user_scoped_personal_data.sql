-- Personal data belongs to a user (ADR 0001). Existing rows belong to user 1: the local
-- owner, and on the server the first administrator. Tables that nothing references are
-- rebuilt with (user_id, ...) keys and no default user, so an unscoped write fails loudly;
-- referenced tables gain a column, because dropping them would cascade to their children.

CREATE TABLE user_episode_state_scoped (
    user_id INTEGER NOT NULL,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0,
    completed INTEGER NOT NULL DEFAULT 0,
    queued INTEGER NOT NULL DEFAULT 0,
    list_name TEXT,
    play_position_seconds REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    queue_position INTEGER,
    in_inbox INTEGER NOT NULL DEFAULT 0 CHECK (in_inbox IN (0, 1)),
    last_played_at TEXT,
    is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
    in_library INTEGER NOT NULL DEFAULT 1 CHECK (in_library IN (0, 1)),
    PRIMARY KEY (user_id, episode_id)
);
INSERT INTO user_episode_state_scoped(
    user_id, episode_id, starred, completed, queued, list_name, play_position_seconds,
    updated_at, queue_position, in_inbox, last_played_at, is_read, in_library
)
SELECT 1, episode_id, starred, completed, queued, list_name, play_position_seconds,
       updated_at, queue_position, in_inbox, last_played_at, is_read, in_library
FROM user_episode_state;
DROP TABLE user_episode_state;
ALTER TABLE user_episode_state_scoped RENAME TO user_episode_state;
CREATE INDEX idx_user_episode_state_flags ON user_episode_state(user_id, starred, completed, queued);
CREATE INDEX idx_user_episode_state_queue_order ON user_episode_state(user_id, queued, queue_position);
CREATE INDEX idx_user_episode_state_inbox ON user_episode_state(user_id, in_inbox, episode_id);
CREATE INDEX idx_user_episode_state_last_played
    ON user_episode_state(user_id, last_played_at DESC, episode_id);
CREATE INDEX idx_user_episode_read ON user_episode_state(user_id, is_read);
CREATE INDEX idx_user_episode_library ON user_episode_state(user_id, in_library, episode_id);
CREATE INDEX idx_user_episode_state_episode ON user_episode_state(episode_id);

CREATE TABLE user_podcast_state_scoped (
    user_id INTEGER NOT NULL,
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
    notifications_enabled INTEGER NOT NULL DEFAULT 0 CHECK (notifications_enabled IN (0, 1)),
    updated_at TEXT NOT NULL,
    following INTEGER NOT NULL DEFAULT 0 CHECK (following IN (0, 1)),
    PRIMARY KEY (user_id, podcast_id)
);
INSERT INTO user_podcast_state_scoped(
    user_id, podcast_id, starred, notifications_enabled, updated_at, following
)
SELECT 1, podcast_id, starred, notifications_enabled, updated_at, following
FROM user_podcast_state;
DROP TABLE user_podcast_state;
ALTER TABLE user_podcast_state_scoped RENAME TO user_podcast_state;
CREATE INDEX idx_user_podcast_state_podcast ON user_podcast_state(podcast_id, following);

CREATE TABLE episode_chat_history_scoped (
    user_id INTEGER NOT NULL,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL DEFAULT 0,
    messages_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (user_id, episode_id)
);
INSERT INTO episode_chat_history_scoped(user_id, episode_id, revision, messages_json)
SELECT 1, episode_id, revision, messages_json FROM episode_chat_history;
DROP TABLE episode_chat_history;
ALTER TABLE episode_chat_history_scoped RENAME TO episode_chat_history;

CREATE TABLE podcast_list_memberships_scoped (
    user_id INTEGER NOT NULL,
    podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
    list_id INTEGER NOT NULL REFERENCES user_lists(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, podcast_id)
);
INSERT INTO podcast_list_memberships_scoped(user_id, podcast_id, list_id, created_at, updated_at)
SELECT 1, podcast_id, list_id, created_at, updated_at FROM podcast_list_memberships;
DROP TABLE podcast_list_memberships;
ALTER TABLE podcast_list_memberships_scoped RENAME TO podcast_list_memberships;
CREATE INDEX idx_podcast_list_memberships_list
    ON podcast_list_memberships(list_id, updated_at DESC);

ALTER TABLE user_lists ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
DROP INDEX IF EXISTS idx_user_lists_kind_name;
DROP INDEX IF EXISTS idx_user_lists_updated;
CREATE UNIQUE INDEX idx_user_lists_kind_name
    ON user_lists(user_id, COALESCE(kind, 'episodes'), name);
CREATE INDEX idx_user_lists_updated ON user_lists(user_id, updated_at DESC);

ALTER TABLE clips ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_clips_user_created ON clips(user_id, created_at DESC);

ALTER TABLE highlights ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_highlights_user_episode ON highlights(user_id, episode_id, start_seconds);

ALTER TABLE user_episode_processing_requests ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;

ALTER TABLE retrieval_runs ADD COLUMN user_id INTEGER;

-- The importer owns private imports and every derivative of them.
ALTER TABLE episode_import_metadata ADD COLUMN owner_user_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_episode_import_metadata_owner
    ON episode_import_metadata(owner_user_id, visibility);
